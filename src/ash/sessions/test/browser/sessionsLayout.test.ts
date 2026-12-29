import { expectFloatingToolbarLayout } from '../../../../../test/automation/floatingToolbar.js';
import { sessionsSettingsCloseButton, sessionsSettingsNavigation } from '../../../../../test/automation/sessionsSettings.js';
import { expect, type Locator, type Page } from '@playwright/test';
import { EditorGroup } from '../../../../../test/automation/editors.js';
import { expectInlineInput } from '../../../../../test/automation/inlineEdit.js';
import { Editor } from '../../../../../test/automation/editor.js';
import { QuickAccess } from '../../../../../test/automation/quickaccess.js';
import { Color } from '../../../base/common/color.js';
import { URI } from '../../../base/common/uri.js';
import { StorageTarget } from '../../../platform/storage/common/storage.js';
import { chatCreationKinds, sessionIdentity, threadIdentity } from '../../../workbench/services/sessions/common/session.js';
import { suite, test, setup, teardown } from 'mocha';
import { useBrowserTests } from '../../../../../test/unit/browser/context.js';
import { expectCenteredIcon, expectIconLayout } from '../../../../../test/unit/browser/iconAlignment.js';

suite('sessions browser component', () => {
	const browserTests = useBrowserTests();
	const runtimeErrors = new WeakMap<Page, string[]>();

	test('Agent Window toolbar sizing follows the window across Chat, the library and Code', async () => {
		const { page } = browserTests;
		const windowRoot = page.locator('.ash-sessions-window').first();
		const setSizes = async (standard: number, compact: number) => {
			await windowRoot.evaluate((node, [standard, compact]) => {
				node.style.setProperty('--ash-toolbar-actionSize', `${standard}px`);
				node.style.setProperty('--ash-sessions-compact-action-size', `${compact}px`);
			}, [standard, compact]);
		};
		const square = async (button: Locator, size: number) => {
			await expect(button).toHaveCSS('width', `${size}px`);
			await expect(button).toHaveCSS('height', `${size}px`);
		};

		await page.goto('/sessions.html?artifacts&artifactExamples');
		await page.locator('body[data-ready="true"]').waitFor();
		const navigation = page.locator('.ash-sessions-navigation');
		const mode = page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true });
		const footer = page.locator('.ash-sessions-sidebar-footer');
		const inbox = footer.getByRole('button', { name: 'Inbox' });
		const group = page.locator('.ash-sessions-list-more:visible button').first();
		await square(inbox, 28);
		await square(group, 24);
		await navigation.getByRole('button', { name: 'Your library', exact: true }).click();
		const library = page.locator('.ash-library');
		const more = library.locator('.ash-library-card-toolbar button').first();
		await square(more, 28);
		for (const [size, compact] of [[30, 26], [26, 22]] as const) {
			await setSizes(size, compact);
			await square(inbox, size);
			await square(page.locator('.ash-sessions-titlebar-left').getByRole('button', { name: 'Back', exact: true }), size);
			await expect(mode).toHaveCSS('height', `${size}px`);
			await square(group, compact);
			await square(navigation.getByRole('button', { name: 'New project', exact: true }), compact);
			await square(library.getByRole('button', { name: 'Grid view', exact: true }), size);
			await square(more, size);
		}

		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await mode.click();
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.showSessionActivityBar', true));
		await setSizes(30, 26);
		await square(group, 26);
		await square(page.locator('.ash-session-activity-strip .ash-toolbar button:visible').first(), 26);
		await expect(page.getByRole('button', { name: /^Run on:/ })).toHaveCSS('height', '30px');
		await expect(page.getByRole('button', { name: 'Choose project', exact: true })).toHaveCSS('height', '30px');
	});

	test('Code sidebar hover places time beside the title and shows the execution branch in Chinese', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&sessionHover&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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

	test('Code Chat delegates an addressed agent on the current host in Chinese', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&addressableAgents&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		const editor = new Editor(page.locator('.ash-sessions-chat-slot.active .ash-chat-input-part'));
		await editor.waitForEditorFocus();
		await editor.waitForTypeInEditor('@');
		const option = page.getByRole('option', { name: /@Agent-B/u });
		await expect(option).toBeVisible();
		await expect(page.getByText('智能体', { exact: true }).filter({ visible: true })).toBeVisible();
		await expect(option).not.toHaveAttribute('aria-selected', 'true');
		await editor.input.press('ArrowDown');
		await expect(option).toHaveAttribute('aria-selected', 'true');
		await editor.input.press('Enter');
		await expect.poll(async () => (await editor.lines.allTextContents()).join('\n').trim()).toBe('@Agent-B');
		await editor.waitForTypeInEditor('Check this file');
		await editor.input.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions)).toMatchObject([
			{ host: 'Host A', text: '@Agent-B Check this file', contexts: [{ content: expect.stringContaining('"type":"agentMention"') }] },
		]);
		expect(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls.filter(call => call.method === 'send'))).toEqual([
			{ host: 'Host A', method: 'send', sessionId: 'same', threadId: 'same' },
		]);
	});

	test('Code session drops mark the edge of the entire branch and keep the open session', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&sideThreads&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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
			// Chromium sends dragenter first when the pointer crosses a row boundary.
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
		await page.goto('/sessions.html?multiHost&sessionMode=chat&catalog&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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
		await page.goto('/sessions.html?multiHost&sessionMode=chat&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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
		await page.goto(`/sessions.html?multiHost&sideThreads&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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


	async function expectActivityGlyph(icon: Locator, size: number, labeled = false): Promise<void> {
		await expect(icon).toHaveCSS('width', `${size}px`);
		await expect(icon).toHaveCSS('height', `${size}px`);
		await expect(icon).toHaveCSS('font-size', `${size}px`);
		await expect(icon).toHaveCSS('font-weight', '400');
		expect(await icon.evaluate(element => getComputedStyle(element, '::before').fontVariationSettings)).toBe(`"opsz" ${size}`);
		const offset = await icon.evaluate((element, labeled) => {
			const icon = element.getBoundingClientRect();
			const button = element.closest('button')!.getBoundingClientRect();
			return {
				x: Math.abs(icon.x + icon.width / 2 - button.x - (labeled ? 16 : button.width / 2)),
				y: Math.abs(icon.y + icon.height / 2 - button.y - button.height / 2),
			};
		}, labeled);
		expect(offset.x).toBeLessThanOrEqual(1);
		expect(offset.y).toBeLessThanOrEqual(1);
	}

	async function expectActivityIconSize(navigation: Locator, size: number, count: number): Promise<void> {
		await expect(navigation).not.toHaveClass(/compact/);
		await expect(navigation).toHaveCSS('display', 'flex');
		await expect(navigation).toHaveCSS('justify-content', 'space-between');
		const icons = navigation.locator('.ash-sessions-activity-item > .ash-button-content > .ash-icon-label-icon > .ash-icon');
		await expect(navigation).toHaveCSS('flex-direction', 'column');
		const bounds = (await navigation.boundingBox())!;
		let previousBottom = bounds.y;
		for (const item of await navigation.locator('.ash-sessions-navigation > .ash-action-view-item > .ash-sessions-activity-item').all()) {
			const label = item.locator('.ash-button-label');
			await expect(label).toBeVisible();
			const row = (await item.boundingBox())!;
			expect(row.x - bounds.x).toBeCloseTo(8);
			expect(row.width).toBeCloseTo(bounds.width - 16);
			expect(row.height).toBe(32);
			expect(row.y - previousBottom).toBeGreaterThanOrEqual(2);
			const border = await item.evaluate(element => element.clientLeft);
			expect((await label.boundingBox())!.x - row.x - border).toBeCloseTo(34);
			previousBottom = row.y + row.height;
		}
		await expect(icons).toHaveCount(count);
		const accounts = navigation.page().getByRole('button', { name: 'Accounts', exact: true });
		await expect(accounts).toHaveCount(1);
		const titlebarAccounts = navigation.page().locator('[data-part="titlebar"]').getByRole('button', { name: 'Accounts', exact: true });
		await expect(titlebarAccounts).toHaveCount(0);
		const footer = navigation.page().locator('[data-part="sidebar"] .ash-sessions-sidebar-footer');
		const footerAccounts = footer.getByRole('button', { name: 'Accounts', exact: true });
		await expect(footerAccounts).toBeVisible();
		await expect(footerAccounts).toHaveAttribute('aria-haspopup', 'menu');
		for (const icon of await icons.all()) {
			await expectActivityGlyph(icon, size, true);
		}
	}


	setup(async function () {
		const { page } = browserTests;

		const errors: string[] = [];
		const consoleErrors: string[] = [];
		runtimeErrors.set(page, consoleErrors);
		page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
		page.on('pageerror', error => errors.push(error.message));
		await page.goto('/sessions.html?catalog');
		await page.locator('body[data-ready="true"]').waitFor();
		expect(errors).toEqual([]);
	});

	teardown(async function () {
		const { page } = browserTests;

		const status = () => page.evaluate(() => {
			const integration = window.ashSessionsIntegration;
			return integration && { errors: integration.errors, details: integration.errorDetails };
		});
		if (await status()) await expect.poll(status).toEqual({ errors: [], details: [] });
		expect(runtimeErrors.get(page)).toEqual([]);
	});

	test('catalog pages stay centered as vertical scrollbars appear and disappear', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?search&artifacts&customize');
		await page.locator('body[data-ready="true"]').waitFor();
		for (const label of ['Customize', 'Projects', 'Your library']) {
			await page.locator('.ash-sessions-navigation').getByRole('button', { name: label, exact: true }).click();
			const host = page.locator('.ash-catalog-scroll:visible');
			await expect(host).toHaveCount(1);
			const scroll = host.locator(':scope > .ash-scrollbar-viewport');
			await expect(scroll).toHaveCSS('scrollbar-width', 'none');
			await expect(scroll.locator('.ash-catalog-header')).toHaveCount(label === 'Projects' ? 0 : 1);
			for (const width of [1446, 1100]) {
				await page.setViewportSize({ width, height: 900 });
				const measurements = await scroll.evaluate(element => {
					const column = element.querySelector('.ash-catalog-column')!;
					const measure = () => {
						const frame = element.getBoundingClientRect();
						const content = column.getBoundingClientRect();
						return {
							width: content.width,
							offset: content.left - frame.left,
							overflow: element.scrollWidth > element.clientWidth,
						};
					};
					const before = measure();
					const spacer = document.createElement('div');
					spacer.style.minHeight = '200vh';
					column.append(spacer);
					const during = measure();
					const scrolls = element.scrollHeight > element.clientHeight;
					element.scrollTop = 64;
					const scrolled = element.scrollTop;
					element.scrollTop = 0;
					spacer.remove();
					return { before, during, after: measure(), scrolls, scrolled, width: element.getBoundingClientRect().width };
				});
				const expectedWidth = Math.min(960, measurements.width - 40);
				expect(measurements.before, label).toEqual({ width: expectedWidth, offset: (measurements.width - expectedWidth) / 2, overflow: false });
				expect(measurements.scrolls, label).toBe(true);
				expect(measurements.scrolled, label).toBe(64);
				expect(measurements.during, label).toEqual(measurements.before);
				expect(measurements.after, label).toEqual(measurements.before);
			}
		}
	});

	test('sidebar drag only promotes the content and centered catalog while the sash is active', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?customize');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Customize', exact: true }).click();
		const column = page.locator('.ash-catalog-column:visible');
		const frame = page.locator('.ash-sessions-content-frame').filter({ has: column });
		await expect(column).toHaveCSS('will-change', 'auto');
		await expect(frame).toHaveCSS('will-change', 'auto');
		const before = (await column.boundingBox())!;
		const sash = (await page.locator('.ash-primary-sidebar-sash').boundingBox())!;
		const x = sash.x + sash.width / 2;
		const y = sash.y + sash.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		try {
			await page.mouse.move(x + 80, y);
			await expect(frame).toHaveCSS('will-change', 'transform');
			await expect(column).toHaveCSS('will-change', 'transform');
			await expect.poll(async () => (await column.boundingBox())!.x).toBeCloseTo(before.x + 40, 1);
			expect((await column.boundingBox())!.width).toBe(before.width);
			await page.mouse.move(640, y);
			await expect.poll(async () => (await column.boundingBox())!.width).toBeLessThan(before.width);
			await page.mouse.move(800, y);
			await expect(page.locator('.ash-customize:visible')).toHaveClass(/narrow/);
			await page.mouse.move(x + 80, y);
			await expect(page.locator('.ash-customize:visible')).not.toHaveClass(/narrow/);
		} finally {
			await page.mouse.up();
		}
		await expect(column).toHaveCSS('will-change', 'auto');
		await expect(frame).toHaveCSS('will-change', 'auto');
		expect((await column.boundingBox())!.x).toBeCloseTo(before.x + 40, 1);
	});

	test('Chat and Code drafts share the slot viewport and recover their layout after overflow', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&catalog&search&projectPicker&environmentSetup&locale=en');
		await page.locator('body[data-ready="true"]').waitFor();
		const slot = page.locator('.ash-sessions-chat-slot.active');
		const scroll = slot.locator(':scope > .ash-scrollable-element');
		const viewport = scroll.locator(':scope > .ash-scrollbar-viewport');
		for (const mode of ['Chat', 'Code']) {
			if (mode === 'Code') {
				await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
				await page.locator('[data-action-id="sessions.newSession"] button').click();
			}
			const composer = viewport.locator('.ash-chat-input-part:visible');
			await expect(composer).toBeVisible();
			await expect(viewport).toHaveCount(1);
			await expect.poll(() => viewport.evaluate(node => node.scrollHeight - node.clientHeight)).toBe(0);
			const before = await composer.boundingBox();
			await composer.evaluate(node => node.style.minHeight = '150vh');
			await expect.poll(() => viewport.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(0);
			const rail = scroll.locator(':scope > .ash-scrollbar-track-vertical');
			await viewport.hover({ position: { x: 10, y: 20 } });
			await expect(rail).toBeVisible();
			const circle = await rail.evaluate(node => getComputedStyle(node).getPropertyValue('--ash-cornerRadius-circle').trim());
			await expect(rail.locator('.ash-scrollbar-thumb')).toHaveCSS('border-radius', circle);
			const track = (await rail.boundingBox())!;
			const frame = (await slot.boundingBox())!;
			expect(track.x + track.width).toBeCloseTo(frame.x + frame.width);
			await page.mouse.wheel(0, 80);
			await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
			await composer.evaluate(node => node.style.removeProperty('min-height'));
			await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBe(0);
			await expect.poll(() => composer.boundingBox()).toEqual(before);
		}
	});

	for (const locale of ['en', 'zh-CN']) test(`Home pages share a catalog column and configurable headings (${locale})`, async function () {
		const { page, info } = browserTests;
		await page.goto(`/sessions.html?search&artifacts&customize&locale=${locale}`);
		await page.locator('body[data-ready="true"]').waitFor();
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		const navigation = page.locator('.ash-sessions-navigation');
		await expect(page.locator('.ash-sessions-native-chat-welcome-heading')).toHaveCSS('font-family', '"Ash Serif", "Ash Serif SC", serif');
		for (const [id, label] of [['customize', locale === 'en' ? 'Customize' : '自定义'], ['projects', locale === 'en' ? 'Projects' : '项目'], ['library', locale === 'en' ? 'Your library' : '资源库']]) {
			await navigation.getByRole('button', { name: label, exact: true }).click();
			const heading = page.locator(`.ash-${id}`).getByRole('heading', { level: 1, name: label, exact: true });
			await expect(heading).toBeInViewport();
			await expect(heading).toHaveCSS('font-family', '"Ash Serif", "Ash Serif SC", serif');
			await expect(heading).toHaveCSS('font-size', '24px');
			await expect(heading).toHaveCSS('font-weight', '500');
			await expect(heading).toHaveCSS('line-height', '32px');
			const host = (await page.locator(`.ash-${id}`).boundingBox())!;
			const header = (await page.locator(`.ash-${id} .ash-catalog-header`).boundingBox())!;
			expect(header.width).toBe(Math.min(960, host.width - 40));
			expect(header.x).toBeCloseTo(host.x + (host.width - header.width) / 2);
			expect(header.y - host.y).toBe(20);
			expect((await heading.boundingBox())!.x).toBe(header.x);
			await page.mouse.move(0, 0);
			await page.screenshot({ path: info.outputPath(`${id}-home-${locale}.png`) });
			const viewport = page.viewportSize()!;
			await page.setViewportSize({ width: 740, height: viewport.height });
			const narrowHeader = page.locator(`.ash-${id} .ash-catalog-header`);
			await expect.poll(() => narrowHeader.evaluate(node => node.clientWidth < 740 && node.scrollWidth <= node.clientWidth)).toBe(true);
			await page.screenshot({ path: info.outputPath(`${id}-narrow-${locale}.png`) });
			await page.setViewportSize(viewport);
			if (id === 'projects') {
				await page.locator('.ash-projects-view').getByRole('button', { name: 'Search project fixture', exact: true }).click();
				await expect(page.locator('.ash-projects-page-header')).toBeVisible();
				await expect(heading).toBeHidden();
			}
		}
		const chinese = locale === 'zh-CN';
		await page.getByRole('button', { name: chinese ? '账户' : 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: chinese ? '设置' : 'Settings', exact: true }).click();
		const settings = page.locator('.ash-sessions-settings');
		const sidebar = sessionsSettingsNavigation(settings);
		await sidebar.getByRole('button', { name: chinese ? '外观' : 'Appearance', exact: true }).click();
		const font = settings.getByRole('combobox', { name: chinese ? '页面标题字体' : 'Page title font', exact: true });
		await expect(font).toHaveText('Ash Serif');
		await sidebar.getByRole('searchbox').fill('@id:sessions.pageTitleFontFamily');
		await font.click();
		await page.getByRole('option', { name: chinese ? '跟随界面字体' : 'Follow interface font', exact: true }).click();
		await sessionsSettingsCloseButton(settings).click();
		const artifacts = page.locator('.ash-library');
		const title = artifacts.getByRole('heading', { level: 1 });
		await expect(title).toBeVisible();
		await expect(title).toHaveCSS('font-family', await artifacts.evaluate(element => getComputedStyle(element).fontFamily));
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.pageTitleFontFamily', undefined));
		await expect(title).toHaveCSS('font-family', '"Ash Serif", "Ash Serif SC", serif');
	});

	test('light sidebar keeps hover lighter than selection on warm and cool backgrounds', async () => {
		const { page } = browserTests;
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

	test('Artifacts sidebar menu starts a typed draft without opening the library', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?artifacts');
		await page.locator('body[data-ready="true"]').waitFor();
		const navigation = page.locator('.ash-sessions-navigation');
		const artifacts = navigation.getByRole('button', { name: 'Your library', exact: true });
		await artifacts.hover();
		const hover = await artifacts.evaluate(element => getComputedStyle(element).backgroundColor);
		const add = navigation.getByRole('button', { name: 'New artifact', exact: true });
		await add.hover();
		await page.mouse.down();
		try {
			await expect(artifacts).toHaveCSS('background-color', hover);
			await expect(add).toHaveCSS('background-color', /, 0\.12\)$/);
		} finally {
			await page.mouse.up();
		}
		const items = page.locator('.ash-menu').getByRole('menuitem');
		await expect(items).toHaveCount(chatCreationKinds.length);
		const sidebar = (await page.locator('[data-part="sidebar"]').boundingBox())!;
		const popup = (await page.locator('.ash-context-view-menu:visible').boundingBox())!;
		expect(popup.x).toBeCloseTo(sidebar.x + sidebar.width + 4, 0);
		expect(popup.y).toBeCloseTo((await add.boundingBox())!.y, 0);
		await items.first().hover();
		await expect(artifacts).toHaveCSS('background-color', hover);
		await expect(add).toHaveCSS('background-color', /, 0\.08\)$/);
		await expect(navigation.getByRole('toolbar', { name: 'Your library' })).toHaveCSS('opacity', '1');
		const icons = items.locator('[data-ash-icon-id]');
		expect(await icons.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-ash-icon-id'))))
			.toEqual(chatCreationKinds.map(kind => `${kind}-large`));
		expect(await icons.evaluateAll(nodes => nodes.map(node => getComputedStyle(node, '::before').fontVariationSettings)))
			.toEqual(chatCreationKinds.map(() => '"opsz" 20'));
		const colors = await icons.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).color));
		expect(new Set(colors).size).toBe(chatCreationKinds.length);
		await page.keyboard.press('Escape');
		await expect(add).toBeFocused();
		await add.press('Enter');
		await page.getByRole('menuitem', { name: 'Motion', exact: true }).click();
		const pill = page.locator('.ash-chat-input-artifact-pill[data-artifact-kind="motion"]');
		await expect(pill).toBeVisible();
		await expect(pill.locator('.ash-icon-motion-large')).toHaveCSS('color', colors[chatCreationKinds.indexOf('motion')]!);
		await expect(page.locator('.ash-library')).toBeHidden();
	});

	test('Artifacts menu and creation cards share theme colors at different optical sizes', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?artifacts');
		await page.locator('body[data-ready="true"]').waitFor();
		const nav = page.locator('.ash-sessions-navigation');
		const home = nav.getByRole('button', { name: 'Your library', exact: true });
		await home.click();
		const cards = page.locator('.ash-new-artifact-illustration > .ash-icon');
		const menu = page.locator('.ash-menu').getByRole('menuitem').locator('.ash-icon');
		const colors = (icons: Locator) => icons.evaluateAll(nodes => nodes.map(node => getComputedStyle(node, '::before').color));
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-light', 'ash-high-contrast-dark']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await home.hover();
			await nav.getByRole('button', { name: 'New artifact', exact: true }).click();
			await expect(menu).toHaveCount(chatCreationKinds.length);
			const expected = await colors(cards);
			expect(new Set(expected).size).toBe(chatCreationKinds.length);
			expect(await colors(menu)).toEqual(expected);
			await page.keyboard.press('Escape');
		}
	});

	test('Artifacts creation cards scroll in one row and only show controls at clipped edges', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 906, height: 780 });
		await page.goto('/sessions.html?artifacts&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: '资源库', exact: true }).click();
		const home = page.locator('.ash-library');
		const row = home.locator('.ash-new-artifact');
		const viewport = row.locator('.ash-scrollbar-viewport');
		const tiles = row.locator('.ash-new-artifact-button');
		const left = row.getByRole('button', { name: '向左滚动' });
		const right = row.getByRole('button', { name: '向右滚动' });
		await expect(tiles).toHaveCount(chatCreationKinds.length);
		await expect(right).toBeVisible();
		await expect(left).toBeHidden();
		await expect(viewport).toHaveCSS('mask-image', /linear-gradient/);
		await home.screenshot({ path: info.outputPath('artifacts-start.png') });
		expect(await tiles.evaluateAll(nodes => new Set(nodes.map(node => node.getBoundingClientRect().top)).size)).toBe(1);
		const first = tiles.first().locator('.ash-new-artifact-illustration');
		const bounds = (await first.boundingBox())!;
		expect(bounds).toMatchObject({ width: 120, height: 84 });
		const arrow = (await right.boundingBox())!;
		expect(arrow.y + arrow.height / 2).toBeCloseTo(bounds.y + bounds.height / 2);
		expect(bounds.x).toBe((await page.locator('.ash-artifacts-introduction').boundingBox())!.x);
		const column = (await row.boundingBox())!;
		expect(arrow.x + arrow.width / 2).toBeCloseTo(column.x + column.width);

		await right.click();
		await expect(right).toBeHidden();
		await expect(left).toBeVisible();
		await expect(tiles.last()).toBeInViewport({ ratio: 1 });
		await page.mouse.move(0, 0);
		await home.screenshot({ path: info.outputPath('artifacts-end.png') });
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await left.press('Enter');
		await expect(tiles.first()).toBeFocused();
		await expect(left).toBeHidden();
		await tiles.first().blur();
		await viewport.hover();
		await page.mouse.wheel(100, 0);
		await expect(left).toBeVisible();
		await expect(right).toBeVisible();
		await page.mouse.move(0, 0);
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await expect(viewport).toHaveCSS('mask-image', /linear-gradient/);
		await home.screenshot({ path: info.outputPath('artifacts-middle.png') });
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		await expect(viewport).toHaveCSS('mask-image', 'none');
		await expect(right).toBeVisible();

		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		await page.setViewportSize({ width: 660, height: 780 });
		await left.click();
		await expect(left).toBeHidden();
		await right.click();
		await expect(left).toBeVisible();
		await expect(right).toBeVisible();
		const revealed = (await tiles.nth(2).boundingBox())!;
		const back = (await left.boundingBox())!;
		expect(revealed.x).toBeGreaterThan(back.x + back.width);
		expect(revealed.x + revealed.width).toBeLessThan((await right.boundingBox())!.x);
		await tiles.first().focus();
		for (let i = 1; i < chatCreationKinds.length; i++) {
			await page.keyboard.press('Tab');
			await expect(tiles.nth(i)).toBeFocused();
			await expect(tiles.nth(i)).toBeInViewport({ ratio: 1 });
			if (i < chatCreationKinds.length - 1) {
				const tile = (await tiles.nth(i).boundingBox())!;
				expect(tile.x + tile.width).toBeLessThan((await right.boundingBox())!.x);
			}
		}
		await page.setViewportSize({ width: 1400, height: 780 });
		await expect(left).toBeHidden();
		await expect(right).toBeHidden();
		await expect(viewport).toHaveCSS('mask-image', 'none');
		await expect(tiles.first()).toBeInViewport({ ratio: 1 });
		await expect(tiles.last()).toBeInViewport({ ratio: 1 });
	});

	test('Your library switches between localized Assets, Artifacts and Chats tabs with the keyboard', async function () {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?artifacts&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: '资源库', exact: true }).click();
		const creator = page.locator('.ash-library');
		await expect(creator).toHaveAccessibleName('资源库');
		const icons = creator.locator('.ash-new-artifact-illustration > .ash-icon');
		await expect(icons).toHaveCount(chatCreationKinds.length);
		expect(await icons.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-ash-icon-id'))))
			.toEqual(chatCreationKinds.map(kind => `${kind}-40`));
		await expect(icons.first()).toHaveCSS('font-family', '"Ash UI Variable"');
		await expect(icons.first()).toHaveCSS('font-size', '40px');
		await expect(icons.first()).toHaveCSS('font-weight', '400');
		expect(await icons.evaluateAll(nodes => nodes.map(node => getComputedStyle(node, '::before').fontVariationSettings)))
			.toEqual(chatCreationKinds.map(() => '"opsz" 40'));
		expect(await page.evaluate(async () => (await document.fonts.load('40px "Ash UI Variable"')).length)).toBeGreaterThan(0);
		await expect(page.locator('.ash-artifact-editor-header:visible')).toHaveCount(0);
		const tabs = creator.getByRole('tablist', { name: '资源库' });
		const artifacts = tabs.getByRole('tab', { name: 'Artifacts', exact: true });
		const chats = tabs.getByRole('tab', { name: '聊天', exact: true });
		const panel = creator.getByRole('tabpanel');
		await expect(tabs.getByRole('tab')).toHaveText(['素材', 'Artifacts', '聊天']);
		await expect(artifacts).toHaveAttribute('aria-selected', 'true');
		await expect(panel).toHaveAccessibleName('Artifacts');
		const searches = creator.getByRole('searchbox', { includeHidden: true });
		await expect(searches).toHaveCount(1);
		await expect(chats).toHaveAttribute('aria-controls', (await panel.getAttribute('id'))!);
		await creator.screenshot({ path: info.outputPath('library-zh-CN.png') });
		await artifacts.focus();
		await page.keyboard.press('ArrowRight');
		await expect(chats).toBeFocused();
		await expect(artifacts).toHaveAttribute('aria-selected', 'true');
		await page.keyboard.press('Enter');
		await expect(chats).toHaveAttribute('aria-selected', 'true');
		await expect(panel).toHaveAccessibleName('聊天');
		await expect(searches).toHaveCount(2);
		await chats.press('Alt+F1');
		const help = page.locator('.ash-accessible-view-content');
		await expect(help).toHaveValue(/在聊天中可按标题搜索/u);
		await expect(help).not.toHaveValue(/在 Artifacts 中/u);
		await page.keyboard.press('Escape');
		await expect(chats).toBeFocused();
		await expect(creator.getByRole('searchbox', { name: '搜索聊天' })).toBeVisible();
		await expect(creator.getByRole('button', { name: '新建聊天' })).toBeVisible();
		await expect(creator.locator('.ash-new-artifact')).toBeHidden();
		await page.keyboard.press('ArrowLeft');
		await expect(artifacts).toBeFocused();
		await page.keyboard.press('ArrowLeft');
		await expect(tabs.getByRole('tab', { name: '素材' })).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(panel).toHaveAccessibleName('素材');
		await expect(searches).toHaveCount(3);
		await expect(creator.getByRole('searchbox', { name: '搜索素材' })).toBeVisible();
		const add = creator.getByRole('button', { name: '添加', exact: true });
		await expect(add.locator('.ash-dropdown-menu-indicator [data-ash-icon-id="chevron-down-compact"]')).toBeVisible();
		await add.press('ArrowDown');
		await expect(page.getByRole('menuitem', { name: '导入文件' })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(creator.getByRole('button', { name: '添加文本' })).toHaveCount(0);
		await expect(creator.locator('.ash-assets-empty')).toHaveCSS('margin-top', '0px');
		await artifacts.click();
		await expect(panel).toHaveAccessibleName('Artifacts');
		await expect(searches).toHaveCount(3);
		await expect(creator.locator('.ash-new-artifact')).toBeVisible();
		await chats.click();
		await creator.getByRole('button', { name: '新建聊天' }).click();
		await expect(creator).toBeHidden();
		await expect(page.locator('.ash-sessions-native-chat-welcome-heading')).toBeVisible();
	});

	test('Your library toggles creation shortcuts from New and remembers their visibility', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?artifacts&artifactExamples');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		const library = page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true });
		await library.click();
		const home = page.locator('.ash-library-home');
		const cards = home.locator('.ash-new-artifact-button');
		const trigger = home.getByRole('button', { name: 'New', exact: true });
		const shortcuts = home.locator('.ash-creation-shortcuts');
		const popup = page.locator('.ash-artifacts-new-menu');
		const labels = ['Docs', 'Slides', 'Design', 'Sheets', 'Whiteboard', 'Data', 'Motion'];
		await expect(cards).toHaveText(labels);
		await expect(trigger).toBeVisible();
		await expect(shortcuts).toBeVisible();
		await expect(shortcuts.getByRole('button', { name: /^Hide/ })).toHaveCount(0);
		await home.screenshot({ path: info.outputPath('library-shortcuts.png') });
		const indicator = trigger.locator('[data-ash-icon-id="chevron-down-compact"]');
		await expect(indicator).toBeVisible();
		await expect(indicator).toHaveCSS('font-size', '12px');
		await trigger.press('Enter');
		await expect(popup.getByRole('menuitem', { name: 'Docs' })).toBeFocused();
		await expect(popup.locator('.ash-button-label')).toHaveText(['Docs', 'Slides', 'Sheets', 'Design', 'More types', 'New folder', 'Hide creation shortcuts']);
		await expect(popup.locator('.ash-submenu-indicator > .ash-icon-chevron-right')).toHaveCSS('font-size', '16px');
		await expect(trigger).toHaveAttribute('aria-expanded', 'true');
		await home.screenshot({ path: info.outputPath('library-new.png') });
		await page.keyboard.press('Escape');
		await expect(popup).toBeHidden();
		await expect(trigger).toBeFocused();
		await trigger.press('Enter');
		await popup.getByRole('menuitem', { name: 'Hide creation shortcuts' }).press('Enter');
		await expect(shortcuts).toBeHidden();
		await expect(trigger).toBeFocused();
		await page.reload();
		await page.locator('body[data-ready="true"]').waitFor();
		await library.click();
		await expect(trigger).toBeVisible();
		await expect(shortcuts).toBeHidden();
		await trigger.click();
		await popup.getByRole('menuitem', { name: 'Show creation shortcuts' }).click();
		await expect(shortcuts).toBeVisible();
		await expect(cards).toHaveText(labels);
		await trigger.click();
		await popup.getByRole('menuitem', { name: 'More types' }).press('ArrowRight');
		await expect(page.getByRole('menuitem', { name: 'Whiteboard' })).toBeFocused();
		await page.keyboard.press('ArrowLeft');
		await expect(popup.getByRole('menuitem', { name: 'More types' })).toBeFocused();
		await popup.getByRole('menuitem', { name: 'Slides' }).click();
		await expect(page.locator('.ash-chat-input-artifact-pill:visible')).toHaveAttribute('data-artifact-kind', 'slides');
		await library.click();
		await expect(trigger).toBeVisible();
		await expect(shortcuts).toBeVisible();
	});

	test('Your library creates, opens and leaves folders in grid and list views', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?artifacts&artifactExamples');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		const home = page.locator('.ash-library-home');
		const cards = home.locator('.ash-artifacts-card');
		await expect(cards.nth(1)).toBeVisible();
		await home.getByRole('button', { name: 'New', exact: true }).click();
		await expect(page.locator('.ash-artifacts-new-menu')).toHaveClass(/ash-menu-indicators-trailing/);
		await page.getByRole('menuitem', { name: 'New folder' }).click();
		const name = page.getByRole('dialog', { name: 'New folder' }).getByRole('textbox', { name: 'Folder name' });
		await expect(name).toBeFocused();
		await name.fill('Launch');
		await name.press('Enter');
		const folder = home.getByRole('button', { name: 'Launch, Folder', exact: true });
		const back = home.getByRole('button', { name: 'All artifacts', exact: true });
		await expect(cards.first()).toHaveAccessibleName('Launch, Folder');
		await expect(folder.locator('.ash-artifacts-folder-slot:empty')).toHaveCount(4);
		await folder.press('Enter');
		await expect(back).toBeFocused();
		await expect(home.getByText('This folder is empty.')).toBeVisible();
		await back.click();
		await expect(folder).toBeFocused();
		const sheet = cards.filter({ hasText: 'Sheets example' });
		await sheet.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Move to' }).press('ArrowRight');
		const destinations = page.locator('.ash-artifacts-folder-menu');
		const destination = destinations.getByRole('menuitemcheckbox', { name: 'Launch', exact: true });
		await expect(destination).toHaveAccessibleDescription('Only you');
		await expect(destination.locator('.ash-menu-hint')).toHaveText('Only you');
		await expect(destinations.getByRole('menuitemcheckbox', { name: 'No folder', exact: true })).toHaveAccessibleDescription('Moves it out of any folder.');
		await destination.click();
		await expect(sheet.locator('time')).toContainText('Launch');
		await expect(folder.locator('.ash-artifacts-folder-slot:empty')).toHaveCount(3);
		await expect(folder.locator('.ash-artifacts-folder-slot .ash-icon')).toHaveCount(1);
		await expect(folder.locator('.ash-artifacts-folder-preview > *')).toHaveCount(1);
		await home.screenshot({ path: info.outputPath('artifact-folders.png') });
		await folder.click();
		await expect(cards).toHaveCount(1);
		await expect(sheet).toBeVisible();
		await expect(sheet.locator('time')).not.toContainText('Launch');
		await back.click();
		await home.getByRole('button', { name: 'List view', exact: true }).click();
		await expect(cards.first()).toHaveAccessibleName('Launch, Folder');
		await folder.click();
		await expect(cards).toHaveCount(1);
		await expect(sheet).toBeVisible();
		await back.click();
		const filter = home.getByRole('button', { name: 'Sort and filter' });
		await filter.click();
		await page.getByRole('menuitem', { name: 'Folder', exact: true }).press('ArrowRight');
		await page.getByRole('menuitemradio', { name: 'Launch' }).click();
		await expect(cards).toHaveCount(1);
		await expect(sheet).toBeVisible();
		await filter.click();
		await page.getByText('Reset filters', { exact: true }).click();
		await expect(cards.nth(1)).toBeVisible();
	});

	test('Agent Window messages share the form layout and keep one focused action across severities', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?dialogMessages');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		for (const [title, severity, message, detail] of [
			['Information', 'info', 'Saved.', ''],
			['Warning', 'warning', 'Check the destination.', 'The folder is read-only.'],
			['Error', 'error', 'Could not save.', 'Permission denied.'],
		] as const) {
			const dialog = page.getByRole('dialog', { name: title });
			await expect(dialog).toHaveClass(/\bash-dialog-form\b/);
			const radius = await dialog.evaluate(node => getComputedStyle(node).getPropertyValue('--ash-cornerRadius-xxLarge').trim());
			await expect(dialog).toHaveCSS('border-radius', radius);
			await expect(dialog).toHaveAttribute('data-dialog-severity', severity);
			await expect(dialog.locator('.ash-dialog-icon')).toBeVisible();
			await expect(dialog.locator('.ash-dialog-message')).toHaveText(message);
			await expect(dialog).toHaveAccessibleDescription(detail);
			await expect(dialog.locator('.ash-dialog-actions button')).toHaveText(['OK']);
			await expect(dialog.getByRole('button', { name: 'OK' })).toBeFocused();
			await page.keyboard.press(severity === 'warning' ? 'Escape' : 'Enter');
			await expect(dialog).toHaveCount(0);
		}
	});

	test('Your library uses the folder form for Move to and keeps duplicate names editable in New', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1214, height: 798 });
		await page.goto('/sessions.html?artifacts&artifactExamples');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library' }).click();
		const home = page.locator('.ash-library-home');
		const sheet = home.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' });
		const more = home.getByRole('button', { name: 'More actions for Sheets example' });
		const moveToNewFolder = async () => {
			await sheet.hover();
			await more.click();
			await page.getByRole('menuitem', { name: 'Move to' }).press('ArrowRight');
			await page.getByRole('menuitem', { name: 'New folder' }).click();
		};
		await moveToNewFolder();
		const dialog = page.getByRole('dialog', { name: 'New folder', exact: true });
		const name = dialog.getByRole('textbox', { name: 'Folder name' });
		const create = dialog.getByRole('button', { name: 'Create', exact: true });
		await expect(name).toBeFocused();
		await expect(dialog).toHaveClass(/\bash-dialog-form\b/);
		await expect(dialog.locator('.ash-input-box-form')).toBeVisible();
		await expect(dialog.locator('.ash-dialog-icon, .ash-dialog-close, .ash-dialog-message')).toHaveCount(0);
		await page.screenshot({ path: info.outputPath('artifact-new-folder.png') });
		await name.fill('x'.repeat(201));
		await name.press('Enter');
		await expect(dialog).toHaveAccessibleDescription(/200/);
		await expect(name).toHaveValue('x'.repeat(201));
		await name.fill('   ');
		await create.click();
		await expect(name).toHaveValue('');
		await expect(dialog).toHaveAccessibleDescription(/200/);
		await name.press('Escape');
		await expect(more).toBeFocused();
		await moveToNewFolder();
		await expect(name).toHaveValue('');
		await name.fill('  Launch  ');
		await create.click();
		await expect(dialog).toBeHidden();
		await expect(sheet.locator('time')).toContainText('Launch');
		await expect(more).toBeFocused();

		const trigger = home.getByRole('button', { name: 'New', exact: true });
		await trigger.click();
		await page.getByRole('menuitem', { name: 'New folder' }).click();
		await name.fill('launch');
		await name.press('Enter');
		await expect(dialog).toHaveAccessibleDescription(/already exists/);
		await expect(name).toHaveValue('launch');
		await expect(name).toBeFocused();
		await page.setViewportSize({ width: 360, height: 640 });
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await expect(dialog.getByText(/already exists/)).toBeInViewport({ ratio: 1 });
		await expect(create).toBeInViewport({ ratio: 1 });
		await page.screenshot({ path: info.outputPath('artifact-new-folder-narrow.png') });
		await name.fill('Review');
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(trigger).toBeFocused();
		await expect(home.getByRole('button', { name: 'Review, Folder' })).toHaveCount(0);
	});

	test('Your library keeps tabs stable when page actions change', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?artifacts');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		const home = page.locator('.ash-library-home');
		const positions = () => home.locator('.ash-tab, .ash-library-panel').evaluateAll(nodes => nodes.map(node => {
			const { x, y } = node.getBoundingClientRect();
			return { x, y };
		}));
		for (const width of [1200, 740]) {
			await page.setViewportSize({ width, height: 798 });
			await home.getByRole('tab', { name: 'Artifacts' }).click();
			const initial = await positions();
			for (const name of ['Chats', 'Assets', 'Artifacts']) {
				await home.getByRole('tab', { name }).click();
				expect(await positions()).toEqual(initial);
			}
		}
	});

	test('Your library lists project chats once by activity and keeps the two searches separate', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?artifacts&projectCreation&projectRecents=remote');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		const home = page.locator('.ash-library-home');
		const artifacts = home.getByRole('tab', { name: 'Artifacts' });
		const chats = home.getByRole('tab', { name: 'Chats' });
		await expect(home.getByRole('tab')).toHaveText(['Assets', 'Artifacts', 'Chats']);
		const search = home.getByRole('searchbox');
		await search.fill('Slides');
		await chats.click();
		await expect(home.getByRole('button', { name: 'New chat', exact: true })).toHaveText('New');
		await expect(search).toHaveValue('');
		const rows = home.locator('.ash-project-recent-title');
		await expect(rows).toHaveText(['Recent chat', 'Older chat']);
		const recent = home.getByRole('button', { name: 'Recent chat', exact: true });
		await expect(recent).toHaveAccessibleDescription('Ready for review');
		await expect(home.getByRole('button', { name: 'Older chat', exact: true })).toHaveAccessibleDescription('Needs input');
		await expect(home.locator('.ash-project-recent-heading > .ash-session-status-icon, .ash-project-recent-heading > button [data-ash-icon-id]')).toHaveCount(0);
		await expect(home.getByRole('toolbar', { name: 'Artifact actions' })).toBeHidden();
		const actions = home.getByRole('toolbar', { name: 'Recent chat', exact: true });
		const more = actions.getByRole('button', { name: 'More chat actions' });
		const time = home.locator('.ash-project-recent time').first();
		await recent.hover();
		await expect(actions).toHaveCSS('opacity', '1');
		await expect(time).toBeVisible();
		const titleBox = (await rows.first().boundingBox())!;
		const moreBox = (await more.boundingBox())!;
		const timeBox = (await time.boundingBox())!;
		expect(moreBox.x - titleBox.x - titleBox.width).toBeLessThanOrEqual(8);
		expect(moreBox.x).toBeGreaterThanOrEqual(titleBox.x + titleBox.width);
		expect(timeBox.x).toBeCloseTo(titleBox.x, 0);
		expect(timeBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);
		expect((await rows.last().boundingBox())!.x).toBeCloseTo(titleBox.x, 0);
		expect((await home.locator('.ash-project-recent time').last().boundingBox())!.x).toBeCloseTo(titleBox.x, 0);
		await home.screenshot({ path: info.outputPath('library-chats.png') });
		await more.click();
		await expect(page.getByRole('menu').getByText('Unpin', { exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(more).toBeFocused();
		await search.fill('absent');
		await expect(home.getByText('No matching chats.')).toBeVisible();
		await search.fill('RECENT');
		await expect(rows).toHaveText(['Recent chat']);
		await artifacts.click();
		await expect(search).toHaveValue('Slides');
		await expect(home.locator('.ash-new-artifact')).toBeHidden();
		await search.fill('');
		await expect(home.locator('.ash-new-artifact')).toBeVisible();
		await chats.click();
		await expect(search).toHaveValue('RECENT');
		await recent.click();
		await expect(page.locator('body')).toHaveAttribute('data-opened-conversation', 'recent');
	});

	test('Your library moves a chat through the Move to group submenu', async () => {
		const { page, info } = browserTests;
		const viewport = { width: 1214, height: 798 };
		await page.setViewportSize(viewport);
		await page.goto('/sessions.html?compactChat&multiHost&sessionMode=chat&artifacts&projectCreation&projectRecents=groups');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library' }).click();
		const home = page.locator('.ash-library-home');
		await home.getByRole('tab', { name: 'Chats' }).click();
		const more = (title: string) => home.getByRole('toolbar', { name: title }).getByRole('button', { name: 'More chat actions' });
		const move = page.getByRole('menuitem', { name: 'Move to group', exact: true });
		const submenu = page.getByRole('menu', { name: 'Move to group', exact: true });
		const newGroup = submenu.getByRole('menuitem', { name: 'New group…' });
		const review = submenu.getByRole('menuitemradio', { name: 'Review', exact: true });
		const ungrouped = submenu.getByRole('menuitemradio', { name: 'Ungrouped' });
		const openGroups = async (title: string, keyboard = false) => {
			await home.getByRole('button', { name: title, exact: true }).hover();
			await more(title).click();
			if (keyboard) await move.press('ArrowRight');
			else await move.hover();
			await expect(submenu).toBeVisible();
		};
		await openGroups('Recent chat');
		await expect(submenu.getByRole('menuitemradio')).toHaveCount(0);
		await expect(submenu.getByRole('menuitem')).toHaveText(['New group…']);
		await page.screenshot({ path: info.outputPath('move-to-first-group.png') });
		await newGroup.click();
		const create = page.getByRole('dialog', { name: 'New group' });
		const name = create.getByRole('textbox', { name: 'Group name' });
		await expect(name).toBeFocused();
		const box = (await create.boundingBox())!;
		await expect(create).toHaveClass(/\bash-dialog-form\b/);
		await expect(create.locator('.ash-input-box-form')).toBeVisible();
		expect(box.x + box.width / 2).toBeCloseTo(viewport.width / 2, 0);
		expect(box.y + box.height / 2).toBeCloseTo(viewport.height / 2, 0);
		await create.getByRole('button', { name: 'Create group' }).click();
		await expect(create).toHaveAccessibleDescription(/128/);
		await expect(name).toBeFocused();
		await name.fill('Review');
		await page.screenshot({ path: info.outputPath('new-group.png') });
		await name.press('Enter');
		await expect(create).toBeHidden();

		await openGroups('Older chat', true);
		await expect(submenu.getByRole('menuitemradio')).toHaveText(['Review', 'Ungrouped']);
		await expect(ungrouped).toBeChecked();
		await expect(review).toBeFocused();
		await review.press('Enter');
		await expect(submenu).toBeHidden();
		await openGroups('Older chat');
		await expect(review).toBeChecked();
		await expect(ungrouped).not.toBeChecked();
		await page.screenshot({ path: info.outputPath('move-to-group.png') });
		const sidebar = page.locator('.ash-sessions-list:visible');
		const headings = sidebar.locator('[data-section^="group:"] > h3');
		await expect(headings).toHaveText(['Review']);
		await newGroup.click();
		await name.fill('Design');
		await name.press('Enter');
		await expect(headings).toHaveText(['Review', 'Design']);
		const parent = headings.first().getByRole('button').first();
		await parent.click();
		await expect(headings).toHaveText(['Review']);
		await parent.click();
		await expect(headings).toHaveText(['Review', 'Design']);
		await openGroups('Older chat');
		await expect(submenu.getByRole('menuitemradio')).toHaveText(['Review', 'Review › Design', 'Ungrouped']);
		await expect(submenu.getByRole('menuitemradio', { name: 'Review › Design' })).toBeChecked();
		await page.screenshot({ path: info.outputPath('move-to-nested-group.png') });
		await ungrouped.click();
		await openGroups('Older chat');
		await expect(ungrouped).toBeChecked();
		await newGroup.click();
		await expect(name).toBeFocused();
		await name.press('Escape');
		await expect(more('Older chat')).toBeFocused();
		await openGroups('Recent chat');
		await expect(review).toBeChecked();
		await newGroup.click();
		await expect(name).toBeFocused();
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await page.setViewportSize({ width: 360, height: 640 });
		await name.fill('Design');
		await expect(create.getByRole('button', { name: 'Create group' })).toBeInViewport();
		await expect(create.getByRole('button', { name: 'Cancel' })).toBeInViewport();
		await page.screenshot({ path: info.outputPath('new-group-narrow.png') });
		await name.press('Escape');
		await expect(create).toBeHidden();
	});

	test('Code renames group headings in place and updates nested menu paths', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?multiHost');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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

	test('Chat lifts the whole group by pointer, cancels cleanly and accepts native chat drops on empty groups', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?multiHost&sessionMode=chat&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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
		await page.goto('/sessions.html?multiHost');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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
		await menu('Move Up').click();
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
		await group('Root').press('Shift+F10');
		await menu('Move Up').click();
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

	test('Share previews a chat before sharing and reopens the existing link without uploading again', async () => {
		const { page, context } = browserTests;
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		const requests: { method: string; url: string; owner: string; }[] = [];
		await page.route('https://*/v1/**', async route => {
			const request = route.request();
			requests.push({ method: request.method(), url: request.url(), owner: request.headers().authorization });
			const headers = { 'X-Ash-Share-Protocol': '1', 'Access-Control-Expose-Headers': 'X-Ash-Share-Protocol' };
			if (request.method() === 'DELETE') return route.fulfill({ status: 204, headers });
			if (request.method() === 'PATCH') {
				expect(new URL(request.url()).searchParams.get('ttl')).toBe('0');
				expect(request.headers()['if-match']).toBe('a'.repeat(64));
				return route.fulfill({ headers, json: { version: 'a'.repeat(64) } });
			}
			if (request.method() === 'PUT') {
				expect(request.headers()['content-type']).toBe('application/vnd.ash.chat+json');
				expect(new URL(request.url()).searchParams.has('ttl')).toBe(false);
				expect(request.postData()).toContain('Review complete');
			}
			await route.fulfill({ headers, json: { version: 'a'.repeat(64), expiresAt: Date.now() + 7 * 86_400_000 } });
		});
		await page.goto('/sessions.html?multiHost&emptyEditorArea&locale=en&themeReply=Review%20complete');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		const titlebar = page.locator('[data-part="titlebar"]');
		await expect(titlebar.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
		const more = titlebar.locator('.ash-sessions-titlebar-more:visible');
		const share = page.getByRole('menuitem', { name: 'Share chat', exact: true });
		const dialog = page.getByRole('dialog', { name: 'Share', exact: true });
		await more.click();
		await share.click();
		await expect(dialog.locator('.ash-share-preview-text')).toContainText('Review complete');
		await expect(dialog.getByRole('button', { name: '7 days' })).toBeVisible();
		expect(requests).toHaveLength(0);
		await dialog.getByRole('button', { name: 'Create and copy link', exact: true }).click();
		await expect(dialog.getByRole('button', { name: 'Copy link', exact: true })).toBeVisible();
		await expect(dialog.locator('.ash-share-preview-text')).toBeHidden();
		await expect(dialog.getByRole('button', { name: 'Update shared copy' })).toHaveCount(0);
		const url = requests[0].url.replace('/v1/shares/', '/s/') + '/';
		await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(url);
		await page.keyboard.press('Escape');
		await expect(dialog).toBeHidden();
		await more.click();
		await share.click();
		await expect(dialog.getByRole('button', { name: 'Copy link', exact: true })).toBeVisible();
		expect(requests[0].method).toBe('PUT');
		expect(requests[0].url).toContain('/v1/shares/');
		expect(requests[0].owner).toMatch(/^Bearer [a-f0-9]{64}$/u);
		expect(requests.slice(1)).toEqual([{ ...requests[0], method: 'GET' }]);
		await expect(dialog.locator('.ash-share-address')).toHaveText(url);
		await dialog.getByRole('button', { name: /^Expires /u }).click();
		await page.getByText('No expiration', { exact: true }).click();
		await expect(dialog.getByRole('button', { name: 'No expiration' })).toBeVisible();
		await dialog.getByRole('button', { name: 'Stop sharing' }).click();
		await page.getByRole('dialog').filter({ hasText: 'The link will stop working.' }).getByRole('button', { name: 'Stop sharing' }).click();
		await expect(dialog).toBeHidden();
		expect(requests.map(request => request.method)).toEqual(['PUT', 'GET', 'PATCH', 'DELETE']);
	});

	test('Share keeps private chat links in Ash and checks the service before sending the snapshot', async () => {
		const { page, context } = browserTests;
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		const origin = 'https://private.example.test';
		const operations: string[] = [];
		let privateMode = false;
		let reader = '';
		await page.route('https://*/v1/**', async route => {
			const request = route.request();
			operations.push(request.method());
			expect(request.url()).toContain(origin + '/v1/shares/');
			reader = request.headers()['x-ash-share-reader'];
			expect(reader).toMatch(/^[a-f0-9]{64}$/u);
			expect(request.headers().authorization).not.toContain(reader);
			await route.fulfill({
				headers: {
					'X-Ash-Share-Protocol': '1', 'X-Ash-Share-Mode': 'private',
					'Access-Control-Expose-Headers': 'X-Ash-Share-Protocol, X-Ash-Share-Mode',
				},
				json: { version: 'b'.repeat(64), expiresAt: Date.now() + 7 * 86_400_000 },
			});
		});
		await page.route(origin + '/health', async route => {
			operations.push('health');
			await route.fulfill({
				status: 204, headers: {
					'X-Ash-Share-Mode': privateMode ? 'private' : 'public', 'X-Ash-Share-Protocol': '1',
					'Access-Control-Expose-Headers': 'X-Ash-Share-Mode, X-Ash-Share-Protocol',
				}
			});
		});
		await page.goto('/sessions.html?multiHost&emptyEditorArea&locale=en&themeReply=Internal%20reply');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.evaluate(value => window.ashSessionsIntegration.updateConfiguration('sessions.chat.privateShareServiceUrl', value), origin);
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await page.locator('.ash-sessions-titlebar-more:visible').press('Enter');
		await page.getByRole('menuitem', { name: 'Share chat', exact: true }).press('Enter');
		const dialog = page.getByRole('dialog', { name: 'Share', exact: true });
		await expect(dialog).toContainText('access to the private network');
		await expect(dialog).toContainText('Internal reply');
		const create = dialog.getByRole('button', { name: 'Create and copy link' });
		await create.click();
		await expect(dialog).toContainText('The sharing service is unavailable.');
		expect(operations).toEqual(['health']);
		privateMode = true;
		await create.click();
		await expect(dialog.getByRole('button', { name: 'Copy link', exact: true })).toBeVisible();
		await expect(dialog.getByRole('button', { name: /Open link|System share|Update shared copy/u })).toHaveCount(0);
		await expect(dialog).not.toContainText('No sign-in required');
		const url = new URL(await page.evaluate(() => navigator.clipboard.readText()));
		expect(url.protocol).toBe('ash:');
		expect(url.host).toBe('share');
		expect(url.hash).toBe('#' + reader);
		expect(operations).toEqual(['health', 'health', 'PUT']);
	});

	test('Code sidebar and title bar share the Move to group submenu for the targeted session in Chinese', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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

	test('Your library shows the bound artifact beside its chat and tracks edits and removal', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?artifacts&artifactExamples&projectCreation&projectRecents=artifacts');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		const home = page.locator('.ash-library-home');
		await expect(home.locator('.ash-artifacts-card.sheet')).toContainText('Mina');
		await home.getByRole('tab', { name: 'Chats' }).click();
		const recent = home.locator('.ash-project-recent').filter({ hasText: 'Create a spreadsheet' });
		const thumbnail = recent.locator('.ash-chat-artifact-thumbnail');
		// The catalog can replace the preview between locating it and measuring it.
		const previewBounds = () => recent.evaluate(row => {
			const { x, y, width, height } = row.querySelector('.ash-chat-artifact-thumbnail')!.getBoundingClientRect();
			return { x, y, width, height };
		});
		await expect(thumbnail).toHaveCount(0);
		await page.evaluate(() => window.ashSessionsIntegration.bindChatSheet(true));
		await expect(thumbnail).toContainText('Mina');
		await expect(home.locator('.ash-chat-artifact-thumbnail')).toHaveCount(1);
		await page.evaluate(() => window.ashSessionsIntegration.setArtifactSheetCell(1, 1, 'Rui'));
		await expect(thumbnail).toContainText('Rui');
		await recent.hover();
		await expect(recent.locator('time')).toBeVisible();
		await home.screenshot({ path: info.outputPath('library-chat-sheet.png') });
		const rowBox = (await recent.boundingBox())!;
		const previewBox = await previewBounds();
		expect(rowBox.x + rowBox.width - previewBox.x - previewBox.width).toBeLessThanOrEqual(12);
		await page.mouse.click(previewBox.x + 10, previewBox.y + 10);
		await expect(page.locator('body')).toHaveAttribute('data-opened-conversation', 'recent');
		await page.setViewportSize({ width: 720, height: 740 });
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await recent.getByRole('button', { name: /Create a spreadsheet/ }).focus();
		await page.keyboard.press('Tab');
		const more = recent.getByRole('button', { name: 'More chat actions' });
		await expect(more).toBeFocused();
		const narrowMore = (await more.boundingBox())!;
		expect(narrowMore.x + narrowMore.width).toBeLessThan((await previewBounds()).x);
		await home.screenshot({ path: info.outputPath('library-chat-narrow.png') });
		const title = (await recent.locator('.ash-project-recent-title').boundingBox())!;
		const preview = await previewBounds();
		await more.click();
		await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
		const rename = recent.getByRole('textbox', { name: 'Session name' });
		await expect(rename).toBeFocused();
		await expectInlineInput(rename);
		const editing = (await rename.boundingBox())!;
		expect(editing.x).toBeCloseTo(title.x, 0);
		expect(editing.y + editing.height / 2).toBeCloseTo(title.y + title.height / 2, 0);
		expect(await previewBounds()).toEqual(preview);
		await rename.press('Escape');
		await page.evaluate(() => window.ashSessionsIntegration.bindChatSheet(false));
		await expect(thumbnail).toHaveCount(0);
		await page.evaluate(() => window.ashSessionsIntegration.publishArtifactResource('note', 'Quarterly report'));
		await expect(thumbnail).toContainText('Quarterly report');
	});

	test('Artifacts refreshes a visible DOCX preview larger than 2 MiB without reopening the file', async function () {
		const { page } = browserTests;
		await page.goto('/sessions.html?artifacts');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.publishArtifactResource('brief', 'Initial brief'));
		const preview = page.locator('.ash-artifacts-document');
		await expect(preview).toHaveText('Initial brief');
		const size = await page.evaluate(() => window.ashSessionsIntegration.updateArtifactResource('brief', '# Updated brief\n\n' + '文'.repeat(750_000)));
		expect(size).toBeGreaterThan(2 * 1024 * 1024);
		await expect(preview).toContainText('Updated brief');
		await page.evaluate(() => window.ashSessionsIntegration.updateArtifactResource('brief', '# Final brief'));
		await expect(preview).toHaveText('Final brief');
		await page.locator('.ash-artifacts-card.docs').hover();
		await expect(page.getByRole('tooltip')).toHaveText('Initial brief');
	});

	test('Artifacts card menu targets one sheet from the grid, keyboard and list', async function () {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1512, height: 880 });
		await page.goto('/sessions.html?artifacts&artifactExamples');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		const sidebar = page.locator('.ash-sessions-navigation');
		await sidebar.getByRole('button', { name: 'Your library', exact: true }).click();
		const home = page.locator('.ash-library');
		const sheet = home.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' });
		const toolbar = home.getByRole('toolbar', { name: 'Sheets example', exact: true });
		const more = toolbar.getByRole('button', { name: 'More actions for Sheets example', exact: true });
		await expect(sheet).toContainText('Mina');
		await page.mouse.move(0, 0);
		await expect(toolbar).toHaveCSS('opacity', '0');
		await expect(sheet).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(sheet).toHaveCSS('padding', '0px');
		await sheet.hover();
		await expect(sheet).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(toolbar).toHaveCSS('opacity', '1');
		await expect(more).toHaveCSS('background-color', 'rgb(255, 255, 255)');
		await expect(more).toHaveCSS('border-top', '1px solid rgb(212, 212, 212)');
		const cover = (await sheet.locator('.ash-library-illustration').boundingBox())!;
		const button = (await more.boundingBox())!;
		expect([button.width, button.height]).toEqual([28, 28]);
		expect(button.y - cover.y).toBeCloseTo(16);
		expect(cover.x + cover.width - button.x - button.width).toBeCloseTo(16);
		await more.click();
		const menu = page.locator('.ash-library-card-menu');
		await expect(menu).toHaveCSS('min-width', '180px');
		await expect(menu.locator('.ash-button-label')).toHaveText(['Pin to sidebar', 'Rename', 'Duplicate', 'Share', 'Move to', 'Delete…']);
		await expect(more).toHaveAttribute('aria-expanded', 'true');
		await expect(more).toHaveCSS('background-color', 'rgb(255, 255, 255)');
		await menu.getByRole('menuitem', { name: 'Move to' }).hover();
		const search = page.getByRole('searchbox', { name: 'Search or create a folder' });
		await expect(search).toBeVisible();
		await page.screenshot({ path: info.outputPath('artifacts-card-menu.png') });
		await search.fill('Launch');
		await expect(page.getByText('Create “Launch”', { exact: true })).toBeVisible();
		await search.press('Enter');
		await expect(sheet.locator('time')).toContainText('Launch');
		await sheet.press('Shift+F10');
		await expect(menu.getByRole('menuitem', { name: 'Pin to sidebar' })).toBeFocused();
		await page.keyboard.press('p');
		await expect(sidebar.getByRole('button', { name: 'Sheets example', exact: true })).toBeVisible();
		await sheet.click({ button: 'right' });
		await expect(menu.getByRole('menuitem', { name: 'Unpin from sidebar' })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(more).toBeFocused();
		await home.getByRole('button', { name: 'List view', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await sheet.hover();
		await more.click();
		await menu.getByRole('menuitem', { name: 'Move to' }).press('ArrowRight');
		await expect(search).toBeFocused();
		await search.fill('xyz');
		await expect(page.locator('.ash-artifacts-folder-menu').getByText('Launch', { exact: true })).toHaveCount(0);
		await search.fill('');
		await expect(page.locator('.ash-artifacts-folder-menu').getByText('Launch', { exact: true })).toBeVisible();
		await page.screenshot({ path: info.outputPath('artifacts-card-list.png') });
		await page.getByText('No folder', { exact: true }).click();
		await expect(sheet.locator('time')).not.toContainText('Launch');
		await sheet.press('Shift+F10');
		await menu.getByRole('menuitem', { name: 'Duplicate' }).click();
		const copy = home.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Copy of Sheets example' });
		await expect(copy).toBeVisible();
		await home.getByRole('button', { name: 'Grid view', exact: true }).click();
		await expect(copy).toContainText('Mina');
		await page.evaluate(() => window.ashSessionsIntegration.setArtifactSheetCell(1, 1, 'Rui'));
		await expect(home.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Rui' })).toHaveCount(1);
		await expect(home.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Mina' })).toHaveCount(1);
	});

	test('Data and Sheets share registered toolbars and keep view actions with their own editor', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?artifacts&artifactExamples');
		await page.locator('body[data-ready="true"]').waitFor();
		const home = page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true });
		await home.click();
		await page.locator('.ash-artifacts-card.data').click();
		const header = page.locator('.ash-artifact-editor-header:visible');
		const data = page.locator('.ash-data-editor-pane:visible');
		await expect(data.locator('.ash-data-header')).toHaveCount(0);
		await expect(header.locator('[data-action-id="submenu.sessions.artifacts.titleActions"]')).toHaveCount(1);
		await expect(data.locator('.ash-floating-toolbar [data-action-id="submenu.data.add"]')).toBeVisible();
		await expectFloatingToolbarLayout(data.locator('.ash-floating-toolbar'));
		await header.getByRole('button', { name: 'Source options' }).click();
		await expect(page.getByRole('menuitemcheckbox', { name: 'First row as headers' })).toBeVisible();
		await page.keyboard.press('Escape');
		await header.getByRole('button', { name: 'Source data' }).click();
		await expect(data.locator('.ash-data-source-preview')).toBeVisible();
		await expect(data.locator('.ash-floating-toolbar')).toBeHidden();
		await header.getByRole('button', { name: 'Dashboard' }).click();
		await expect(data.locator('.ash-floating-toolbar')).toBeVisible();

		// An overflowed split button still offers both the mode toggle and its commands.
		await header.evaluate(node => { node.style.maxWidth = '120px'; });
		await header.getByRole('button', { name: 'More Actions' }).click();
		await page.getByRole('menuitem', { name: 'Comment options', exact: true }).hover();
		await expect(page.getByRole('menuitemcheckbox', { name: 'Comment', exact: true })).toBeVisible();
		await page.getByRole('menuitem', { name: 'Show all comments' }).click();
		await expect(page.getByRole('dialog', { name: 'Comments', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(header.getByRole('button', { name: 'More Actions' })).toBeFocused();
		await page.keyboard.press('Escape');
		await header.evaluate(node => { node.style.maxWidth = '250px'; });
		await header.getByRole('button', { name: 'More Actions' }).click();
		await page.getByRole('menuitem', { name: 'Data view', exact: true }).hover();
		await page.getByRole('menuitemcheckbox', { name: 'Source data', exact: true }).click();
		await expect(data.locator('.ash-data-source-preview')).toBeVisible();
		await header.evaluate(node => { node.style.removeProperty('max-width'); });
		await expect(header.getByRole('button', { name: 'Source data' })).toHaveAttribute('aria-pressed', 'true');
		await home.click();
		await page.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' }).click();
		await expect(header.locator('[data-action-id^="data."], [data-action-id^="submenu.data."]')).toHaveCount(0);
		await expect(header.getByRole('toolbar', { name: 'Sheet navigation' }).locator('[data-action-id="sheet.filterViews"]')).toBeVisible();
		await expect(header.locator('.ash-artifact-title-actions [data-action-id="submenu.sessions.artifacts.commentOptions"]')).toBeVisible();
		await expect(header.getByRole('toolbar').getByRole('textbox')).toHaveCount(0);
		const toolbar = page.locator('.ash-artifact-draft-pane:visible .ash-floating-toolbar');
		await expect(toolbar.locator('[data-action-id="sheet.bold"]')).toBeVisible();
		await expect(toolbar.locator('[data-action-id="sheet.ask"]')).toBeVisible();
		await expectFloatingToolbarLayout(toolbar);
		await expect(toolbar.locator('[data-action-id^="data."], [data-action-id^="submenu.data."]')).toHaveCount(0);
	});

	test('Sheet commands focus the current formula bar and preserve the cell while browsing functions', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?artifacts&artifactExamples');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' }).click();
		const sheet = page.locator('.ash-sheets-editor:visible');
		const commands = new QuickAccess(page);
		const address = page.getByRole('textbox', { name: 'Go to cell' });
		const formula = page.getByRole('textbox', { name: 'Formula bar' });
		const cell = sheet.getByRole('textbox', { name: 'Cell C2', exact: true });
		await sheet.getByRole('textbox', { name: 'Cell A1', exact: true }).click();
		await commands.runCommand('sheet.goToCell');
		await expect(address).toBeFocused();
		await address.fill('C2');
		await address.press('Enter');
		await expect(cell).toBeFocused();
		await commands.runCommand('sheet.focusFormulaBar');
		await expect(formula).toBeFocused();
		await expect(formula).toHaveValue('2400');
		await commands.runCommand('sheet.insertFunction');
		await expect(page.getByRole('listbox', { name: 'Functions' })).toBeVisible();
		await expect(formula).toBeFocused();
		await formula.press('Escape');
		await expect(formula).toHaveValue('2400');
		await commands.runCommand('sheet.manageNames');
		await expect(sheet.getByRole('region', { name: 'Named ranges' })).toBeVisible();
		await expect(cell).toHaveValue('2400');
	});

	test('Review cursor follows profile and account changes without guessing among connections', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?artifacts&artifactExamples&subscriptionLogout=work');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' }).click();
		const button = page.locator('.ash-artifact-editor-header:visible').getByRole('button', { name: 'Comment', exact: true });
		const surface = page.locator('.ash-sheets-editor:visible .ash-comment-review');
		await button.click();
		await expect(surface).toHaveCSS('outline-style', 'solid');
		const cursor = () => surface.evaluate(el => {
			const data = getComputedStyle(el).cursor.match(/^url\("data:image\/svg\+xml,([^"]+)"\)/)?.[1];
			return data && new DOMParser().parseFromString(decodeURIComponent(data), 'image/svg+xml').querySelector('text')?.textContent;
		});
		await expect.poll(cursor).toBe('');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.profile.fullName', 'Casey'));
		await surface.getByRole('textbox', { name: 'Cell A1', exact: true }).click();
		const field = page.getByRole('textbox', { name: 'Comment text' });
		const pin = surface.getByRole('button', { name: 'Comments at A1' });
		const bubble = () => pin.evaluate(el => {
			const data = el.style.getPropertyValue('--ash-comment-bubble').split(',')[1].slice(0, -2);
			const svg = new DOMParser().parseFromString(decodeURIComponent(data), 'image/svg+xml');
			return { initial: svg.querySelector('text')?.textContent, color: svg.querySelector('path')?.getAttribute('fill') };
		});
		const panel = page.getByRole('dialog', { name: 'Comments', exact: true });
		const rows = panel.getByRole('article');
		const composer = panel.locator('.ash-comment-composer');
		const expectAvatar = async (row: Locator, initial: string, color: string) => {
			const avatar = row.locator('.ash-comment-avatar');
			await expect(avatar).toHaveAttribute('aria-hidden', 'true');
			await expect(avatar).toHaveText(initial);
			await expect(avatar).toHaveCSS('width', '24px');
			await expect(avatar).toHaveCSS('height', '24px');
			await expect(avatar).toHaveCSS('color', 'rgb(255, 255, 255)');
			await expect(avatar).toHaveCSS('background-color', Color.Format.CSS.formatRGB(Color.fromHex(color)));
		};
		const all = async () => {
			await page.getByRole('button', { name: 'Comment options' }).click();
			await page.getByRole('menuitem', { name: 'Show all comments' }).click();
		};
		await expectAvatar(composer, 'C', '#4b9f37');
		await panel.screenshot({ path: info.outputPath('sheet-comment-new.png') });
		await field.fill('Original post');
		await field.press('Enter');
		await expect.poll(bubble).toEqual({ initial: 'C', color: '#4b9f37' });
		await pin.click();
		await expectAvatar(rows, 'C', '#4b9f37');
		await expect(rows.locator('.ash-comment-author')).toHaveText('You');
		await expectAvatar(composer, 'C', '#4b9f37');
		await field.fill('Reply from another account');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.profile.fullName', undefined));
		await expect.poll(cursor).toBe('');
		await page.evaluate(() => window.ashSessionsIntegration.removeWorkSubscription!());
		await expect.poll(cursor).toBe('G');
		const other = await bubble();
		expect(other.initial).toBe('C');
		expect(other.color).toMatch(/^#[0-9a-f]{6}$/);
		expect(other.color).not.toBe('#4b9f37');
		await expectAvatar(rows, 'C', other.color!);
		await expect(rows.locator('.ash-comment-author')).toHaveText('Casey');
		await expect(pin).toHaveAttribute('aria-expanded', 'true');
		await expectAvatar(composer, 'G', '#4b9f37');
		await expect(field).toHaveValue('Reply from another account');
		await expect(field).toBeFocused();
		await field.press('Enter');
		await expect(pin).toHaveAttribute('aria-expanded', 'false');
		await expect.poll(bubble).toEqual(other);
		await all();
		await expectAvatar(rows, 'C', other.color!);
		await expect(rows.locator('.ash-comment-author')).toHaveText('Casey');
		await panel.screenshot({ path: info.outputPath('sheet-comment-list.png') });
		await rows.getByRole('button', { name: /!A1/ }).click();
		const first = rows.first();
		await expectAvatar(first, 'C', other.color!);
		await expectAvatar(rows.last(), 'G', '#4b9f37');
		await expectAvatar(composer, 'G', '#4b9f37');
		await expect(rows.locator('.ash-comment-author')).toHaveText(['Casey', 'You']);
		await panel.screenshot({ path: info.outputPath('sheet-comment-thread.png') });
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await expectAvatar(first, 'C', other.color!);
		await expectAvatar(rows.last(), 'G', '#4b9f37');
		await expectAvatar(composer, 'G', '#4b9f37');
		await panel.screenshot({ path: info.outputPath('sheet-comment-thread-dark.png') });
		await first.getByRole('button', { name: 'Delete comment', exact: true }).click();
		await expect.poll(bubble).toEqual(other);
		await all();
		await expectAvatar(rows, 'C', other.color!);
		await expect(rows.locator('.ash-comment-author')).toHaveText('Casey');
		await expect(rows.locator('p')).toHaveText('You · Reply from another account');
		await rows.getByRole('button', { name: /!A1/ }).click();
		await expectAvatar(rows, 'G', '#4b9f37');
		await expect(panel.getByRole('article')).toHaveCount(1);
		await expect(panel).toContainText('Reply from another account');
		await panel.getByRole('button', { name: 'Resolve thread' }).click();
		await expect(pin).toHaveCount(0);
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.profile.fullName', 'casey'));
		await expect.poll(cursor).toBe('C');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.profile.fullName', '  Zoë'));
		await expect.poll(cursor).toBe('Z');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.profile.fullName', undefined));
		await expect.poll(cursor).toBe('G');
		await expect(button.locator('.ash-icon-shape-comment-filled')).toBeVisible();
		await button.click();
		await expect(surface).toHaveCount(0);
	});

	test('Sheet comments restore the selected cell and append only on Ask Ash', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?artifacts&artifactExamples');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' }).click();
		const sheet = page.locator('.ash-sheets-editor:visible');
		const header = page.locator('.ash-artifact-editor-header:visible');
		const comment = header.getByRole('button', { name: 'Comment', exact: true });
		const options = header.getByRole('button', { name: 'Comment options' });
		const all = async () => {
			await options.click();
			await page.getByRole('menuitem', { name: 'Show all comments' }).click();
		};
		await comment.press('ArrowDown');
		await expect(page.getByRole('menuitem', { name: 'Hide comment pins' })).toBeVisible();
		await page.keyboard.press('Escape');
		await all();
		await expect(comment).toHaveAttribute('aria-pressed', 'true');
		await page.keyboard.press('Escape');
		await expect(comment).toBeFocused();
		const panel = page.getByRole('dialog', { name: 'Comments', exact: true });
		const draft = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor');
		await all();
		await panel.getByRole('button', { name: 'Close comments' }).click();
		await expect(comment).toBeFocused();
		await sheet.getByRole('textbox', { name: 'Cell A1', exact: true }).click();
		const input = panel.getByRole('textbox', { name: 'Comment text' });
		await input.fill('Check this total');
		await input.press('Enter');
		await expect(sheet.locator('.has-comment')).toHaveCount(1);
		await sheet.getByRole('button', { name: 'Comments at A1' }).click();
		await expect(panel).toContainText('Check this total');
		await input.press('Escape');
		await expect(draft).not.toContainText('Check this total');
		await all();
		await panel.getByRole('article').getByRole('button', { name: /!A1/ }).click();
		await panel.getByRole('button', { name: 'Ask Ash', exact: true }).click();
		await expect(draft).toContainText('Check this total');
		await expect(draft).toContainText('!A1');
	});

	test('Artifact and worksheet titles validate and rename independently with focus restored to each owner', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?artifacts&artifactExamples');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' }).click();
		const activeTab = page.locator('[data-part="titlebar"]').getByRole('tab', { selected: true });
		await expect(activeTab).toHaveAccessibleName('Sheets example');
		const menu = page.getByRole('button', { name: 'Artifact menu', exact: true });
		await menu.press('ContextMenu');
		await expect(page.getByRole('menuitem', { name: 'Rename', exact: true })).toBeVisible();
		await expect(menu).toHaveAttribute('aria-expanded', 'true');
		await page.keyboard.press('Escape');
		await expect(menu).toBeFocused();
		await menu.click();
		await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
		const artifact = page.getByRole('textbox', { name: 'Rename artifact' });
		await expect(artifact).toBeFocused();
		await expectInlineInput(artifact);
		await artifact.fill(' ');
		await artifact.press('Enter');
		await expect(artifact).toHaveAttribute('aria-invalid', 'true');
		await artifact.fill(' Expenses ');
		await artifact.press('Enter');
		await expect(activeTab).toHaveAccessibleName('Expenses');
		await expect(menu).toBeFocused();

		const tabs = page.getByRole('tablist', { name: 'Worksheets' });
		const original = tabs.getByRole('tab', { name: 'Sheet1', exact: true });
		await original.dblclick();
		const sheet = page.getByRole('textbox', { name: 'Rename sheet' });
		await expect(sheet).toHaveValue('Sheet1');
		await expectInlineInput(sheet);
		await sheet.fill('Discard');
		await sheet.press('Escape');
		await expect(original).toBeFocused();
		await original.dblclick();
		await sheet.fill(' Sales ');
		await sheet.press('Enter');
		await expect(tabs.getByRole('tab', { name: 'Sales', exact: true })).toBeFocused();
		await expect(activeTab).toHaveAccessibleName('Expenses');
	});

	test('Artifacts card menu copies a canvas, shares its link and confirms deletion of only the copy', async function () {
		const { page, context, info } = browserTests;
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		let publicUrl = '';
		await page.route('https://*/v1/shares/**', async route => {
			const headers = { 'Access-Control-Allow-Origin': '*', 'X-Ash-Share-Protocol': '1', 'Access-Control-Expose-Headers': 'X-Ash-Share-Protocol' };
			if (route.request().method() === 'DELETE') return route.fulfill({ status: 204, headers });
			publicUrl = route.request().url().replace('/v1/shares/', '/s/') + '/';
			await route.fulfill({ status: 201, headers, json: { version: 'a'.repeat(64), sharedAt: Date.now(), expiresAt: Date.now() + 7 * 86_400_000 } });
		});
		await page.goto('/sessions.html?artifacts&artifactExamples&locale=zh-CN');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: '资源库', exact: true }).click();
		const home = page.locator('.ash-library');
		const menu = page.locator('.ash-library-card-menu');
		const dialog = page.locator('.ash-dialog[open]');
		const original = home.locator('.ash-artifacts-card.design');
		const id = await original.getAttribute('data-artifact-workspace');
		await original.press('Shift+F10');
		await expect(menu.locator('.ash-button-label')).toHaveText(['固定到侧栏', '重命名', '创建副本', '分享', '移动到', '删除…']);
		await menu.getByText('创建副本', { exact: true }).click();
		const copy = home.locator(`.ash-artifacts-card.design:not([data-artifact-workspace="${id}"])`);
		await expect(copy.locator('img')).toBeVisible();
		await copy.press('Shift+F10');
		await page.keyboard.press('r');
		await dialog.getByRole('textbox').fill('活动页面');
		await dialog.getByRole('button', { name: '重命名', exact: true }).click();
		await expect(copy).toContainText('活动页面');
		await copy.press('Shift+F10');
		await menu.getByText('分享', { exact: true }).click();
		await expect(dialog).toContainText('尚未创建公开链接');
		await expect(dialog).toContainText('活动页面');
		expect(publicUrl).toBe('');
		await dialog.getByRole('button', { name: '创建并复制链接', exact: true }).click();
		await expect(dialog).toContainText('分享链接已复制到剪贴板。');
		await expect(dialog).toContainText(publicUrl);
		await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(publicUrl);
		await page.keyboard.press('Escape');
		await page.setViewportSize({ width: 740, height: 900 });
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		await copy.press('Shift+F10');
		await menu.getByRole('menuitem', { name: '移动到', exact: true }).press('ArrowRight');
		await expect(page.getByRole('searchbox', { name: '搜索或新建文件夹' })).toBeFocused();
		await page.screenshot({ path: info.outputPath('artifacts-card-zh-CN.png') });
		await page.keyboard.press('Escape');
		await expect(menu).toBeVisible();
		await menu.getByText('删除…', { exact: true }).click();
		await dialog.getByRole('button', { name: '取消', exact: true }).click();
		await expect(copy).toBeVisible();
		await copy.press('Shift+F10');
		await menu.getByText('删除…', { exact: true }).click();
		await dialog.getByRole('button', { name: '停止分享并删除', exact: true }).click();
		await expect(copy).toHaveCount(0);
		await expect(original).toHaveAttribute('data-artifact-workspace', id!);
	});

	test('Artifacts card menu duplicates a published DOCX into a separately pinned, editable draft', async function () {
		const { page } = browserTests;
		await page.goto('/sessions.html?artifacts');
		await page.locator('body[data-ready="true"]').waitFor();
		const sidebar = page.locator('.ash-sessions-navigation');
		await sidebar.getByRole('button', { name: 'Your library', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.publishArtifactResource('brief', 'Brief'));
		const home = page.locator('.ash-library');
		const menu = page.locator('.ash-library-card-menu');
		await home.getByRole('button', { name: 'More actions for Brief', exact: true }).press('Enter');
		await menu.getByText('Duplicate', { exact: true }).click();
		const copy = home.locator('.ash-artifacts-card.docs').filter({ hasText: 'Copy of Brief' });
		await expect(copy.locator('.ash-artifacts-document')).toContainText('Brief');
		await copy.press('Shift+F10');
		await expect(menu.locator('.ash-button-label')).toHaveText(['Pin to sidebar', 'Rename', 'Duplicate', 'Share', 'Move to', 'Delete…']);
		await page.keyboard.press('p');
		await expect(sidebar.getByRole('button', { name: 'Copy of Brief', exact: true })).toBeVisible();
		await copy.press('Shift+F10');
		await page.keyboard.press('r');
		const dialog = page.locator('.ash-dialog[open]');
		await expect(dialog).toHaveAccessibleName('Rename artifact');
		await expect(dialog.locator('.ash-input-box-form')).toBeVisible();
		await dialog.getByRole('textbox').fill('Edited brief');
		await dialog.getByRole('button', { name: 'Rename', exact: true }).click();
		const pinned = sidebar.getByRole('button', { name: 'Edited brief', exact: true });
		await pinned.click();
		await expect(page.locator('.ash-docs-workspace')).toBeVisible();
		await expect(page.locator('[data-part="titlebar"]').getByRole('tab', { selected: true })).toHaveText('Edited brief');
		await sidebar.getByRole('button', { name: 'Your library', exact: true }).click();
		await home.getByRole('button', { name: 'More actions for Edited brief', exact: true }).press('Enter');
		await menu.getByText('Delete…', { exact: true }).click();
		await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
		await expect(pinned).toHaveCount(0);
		await expect(home.locator('.ash-artifacts-card.docs')).toHaveCount(1);
		await expect(home.locator('.ash-artifacts-document')).toContainText('Brief');
	});

	test('Artifacts grid previews the first page, canvas and table content', async function () {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1350, height: 1110 });
		await page.goto('/sessions.html?artifacts&artifactExamples&locale=zh-CN');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: '资源库', exact: true }).click();
		const artifacts = page.locator('.ash-library');
		const grid = artifacts.locator('.ash-artifacts-work-grid');
		await expect(grid.locator('.ash-artifacts-document')).toContainText('工作室发布简报');
		await expect(grid.locator('.sheet .ash-artifacts-table')).toContainText('Mina');
		for (const kind of ['docs', 'sheet', 'data']) {
			await expect(grid.locator(`.${kind} .ash-library-cover`)).toHaveCSS('aspect-ratio', '4 / 3');
		}
		await expect(grid.locator('.slides .ash-library-cover')).toHaveCSS('aspect-ratio', '16 / 9');
		const slide = grid.locator('.slides .ash-library-cover img');
		await expect(slide).toBeVisible();
		expect(await slide.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
		await page.mouse.move(0, 0);
		await artifacts.screenshot({ path: info.outputPath('artifacts-previews.png') });
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await grid.locator('.slides').hover();
		await artifacts.screenshot({ path: info.outputPath('artifacts-previews-dark.png'), animations: 'disabled' });
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		const preview = grid.locator('.docs .ash-library-illustration');
		await expect(preview).toHaveCSS('border-style', 'solid');
		for (const [width, columns] of [[1100, 2], [740, 1]]) {
			await page.setViewportSize({ width, height: 900 });
			await expect.poll(() => grid.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length)).toBe(columns);
			expect(await grid.evaluate(element => element.scrollWidth)).toBe(await grid.evaluate(element => element.clientWidth));
		}
		const cards = grid.locator('.ash-artifacts-card');
		const firstContent = cards.first().locator('.ash-library-cover > *');
		const lastContent = cards.last().locator('.ash-library-cover > *');
		await cards.last().scrollIntoViewIfNeeded();
		await expect(lastContent).toBeVisible();
		await expect(firstContent).toHaveCount(0);
		await cards.first().scrollIntoViewIfNeeded();
		await expect(firstContent).toBeVisible();
		await expect(lastContent).toHaveCount(0);

		await page.setViewportSize({ width: 1350, height: 1110 });
		const sheet = grid.locator('.ash-artifacts-card.sheet');
		await expect(sheet).toContainText('Mina');
		expect(await sheet.evaluate(button => {
			const table = button.querySelector('.ash-artifacts-table');
			window.ashSessionsIntegration.setArtifactSheetCell(1, 1, 'Rui');
			return table?.isConnected;
		})).toBe(true);
		await expect(sheet).toContainText('Rui');
		const table = await sheet.locator('.ash-artifacts-table').elementHandle();
		await artifacts.locator('.ash-artifacts-sort').click();
		await page.getByRole('menuitem', { name: '所有者', exact: true }).press('ArrowRight');
		await page.getByRole('menuitemradio', { name: '自己', exact: true }).click();
		expect(await table?.evaluate(element => element.isConnected)).toBe(true);
	});

	test('Artifacts catalog toolbar searches, sorts and switches the work results between grid and list', async function () {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?artifacts&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		const home = page.locator('.ash-sessions-navigation').getByRole('button', { name: '资源库', exact: true });
		await home.click();
		const creator = page.locator('.ash-library');
		const actions = creator.getByRole('toolbar', { name: '作品操作' });
		const sort = actions.getByRole('button', { name: /^排序和筛选/u });
		const views = actions.getByRole('group', { name: '作品视图' });
		const grid = views.getByRole('button', { name: '网格视图' });
		const list = views.getByRole('button', { name: '列表视图' });
		const searchInput = creator.getByRole('searchbox', { name: '搜索作品' });
		const panel = creator.locator('.ash-artifacts-results');
		const createTiles = creator.locator('.ash-new-artifact');
		await expect(grid).toHaveAttribute('aria-controls', (await panel.getAttribute('id'))!);
		await expect(list).toHaveAttribute('aria-controls', (await panel.getAttribute('id'))!);
		await expect(sort.locator('[data-ash-icon-id="list-filter"]')).toBeVisible();
		const foreground = await views.evaluate(node => getComputedStyle(node).color);
		for (const [button, id] of [[grid, 'layout-grid'], [list, 'list-unordered']] as const) {
			expect(await button.boundingBox()).toMatchObject({ width: 28, height: 28 });
			const icon = button.locator(`[data-ash-icon-id="${id}"]`);
			await expect(icon).toBeVisible();
			await expect(icon).toHaveCSS('font-size', '20px');
			await expect(icon).toHaveCSS('color', foreground);
		}
		await expect(list).toHaveAttribute('aria-pressed', 'false');
		await grid.hover();
		await expect(page.getByRole('tooltip')).toHaveText('网格视图');
		await expect(searchInput).toBeVisible();
		await expect(createTiles).toBeVisible();

		for (let count = 0; count < 4; count++) {
			await page.evaluate(count => window.ashSessionsIntegration.publishArtifactResource(`layout-${count}`, '未命名文档'), count);
		}
		const cards = panel.getByRole('button', { name: /^未命名文档/u });
		await expect(cards).toHaveCount(4);
		await sort.focus();
		await sort.press('Enter');
		await expect(page.getByRole('menuitem', { name: /排序方式/u })).toBeVisible();
		await page.keyboard.press('Escape');
		await page.keyboard.press('ArrowRight');
		await expect(grid).toBeFocused();
		await grid.press('ArrowLeft');
		await expect(sort).toBeFocused();
		await searchInput.click();
		await expect(searchInput).toBeFocused();
		await creator.screenshot({ path: info.outputPath('artifacts-search-zh-CN.png'), animations: 'disabled' });
		await searchInput.fill('no match');
		await expect(cards).toHaveCount(0);
		await searchInput.press('ArrowLeft');
		await expect(searchInput).toBeFocused();
		await sort.focus();
		await expect(searchInput).toBeVisible();
		await expect(createTiles).toBeHidden();
		await searchInput.fill('');
		await expect(cards).toHaveCount(4);
		await expect(createTiles).toBeVisible();
		await expect(grid).toHaveAttribute('aria-pressed', 'true');
		const [first, second, third, fourth] = await cards.evaluateAll(elements => elements.map(card => {
			const { x, y } = card.getBoundingClientRect();
			return { x, y };
		}));
		expect(second.y).toBe(first.y);
		expect(second.x).toBeGreaterThan(first.x);
		expect(third.y).toBe(first.y);
		expect(third.x).toBeGreaterThan(second.x);
		expect(fourth.y).toBeGreaterThan(first.y);
		expect(fourth.x).toBe(first.x);
		const createBounds = await createTiles.boundingBox();
		await creator.screenshot({ path: info.outputPath('artifacts-grid-zh-CN.png'), animations: 'disabled' });

		await grid.press('Space');
		await expect(grid).toHaveAttribute('aria-pressed', 'true');
		await grid.press('ArrowRight');
		await expect(list).toBeFocused();
		await expect(list).toHaveAttribute('aria-pressed', 'false');
		await list.press('Space');
		await expect(list).toHaveAttribute('aria-pressed', 'true');
		await expect(grid).toHaveAttribute('aria-pressed', 'false');
		await expect(panel.locator('.ash-artifacts-document')).toHaveCount(0);
		const listFirst = (await cards.nth(0).boundingBox())!;
		const listSecond = (await cards.nth(1).boundingBox())!;
		expect(listFirst.x).toBe(listSecond.x);
		expect(listSecond.y).toBeGreaterThan(listFirst.y);
		expect(await createTiles.boundingBox()).toEqual(createBounds);
		await creator.screenshot({ path: info.outputPath('artifacts-list-zh-CN.png'), animations: 'disabled' });
		await list.press('ArrowRight');
		await expect(sort).toBeFocused();
		await grid.click();
		await expect(grid).toHaveAttribute('aria-pressed', 'true');
		await expect(list).toHaveAttribute('aria-pressed', 'false');
		await expect(cards.nth(1)).toHaveCSS('flex-direction', 'column');
		await expect(cards.first().locator('.ash-artifacts-document')).toBeVisible();

		await sort.click();
		await page.getByRole('menuitem', { name: '类型', exact: true }).press('ArrowRight');
		await page.getByRole('menuitemradio', { name: '幻灯片', exact: true }).click();
		await expect(cards).toHaveCount(0);
		await sort.click();
		await page.getByRole('menuitem', { name: '重置筛选', exact: true }).click();
		await expect(cards).toHaveCount(4);
		await expect(sort).toHaveAccessibleName('排序和筛选');

		await page.setViewportSize({ width: 620, height: 860 });
		await searchInput.click();
		await expect(searchInput).toBeFocused();
		await creator.screenshot({ path: info.outputPath('artifacts-search-narrow.png'), animations: 'disabled' });
		expect(await actions.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
		await sort.focus();
		await expect(searchInput).toBeVisible();
		await expect(sort).toBeFocused();
	});

	test('update download becomes Restart to Update above Accounts and supports retry', async function () {
		const { page } = browserTests;
		await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });
		await page.goto('/sessions.html?update&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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
		await page.goto('/sessions.html?update=ready');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await expect(page.getByRole('button', { name: 'Restart to Update', exact: true })).toBeEnabled();
		await expect(page.locator('.ash-sessions-update-status .ash-loading-spinner')).toBeHidden();
	});

	test('Session resource protection only offers inline approval after a stop on the originating host', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&locale=zh-CN&resourceProtection');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const sidebar = page.locator('.ash-sessions-list:visible');
		const open = (host: string) => sidebar.getByRole('button', { name: 'Task from ' + host, exact: true }).click();
		const menu = page.locator('.ash-sessions-titlebar-more:visible');
		const slot = page.locator('.ash-sessions-chat-slot.active');
		const allow = slot.getByRole('button', { name: '仅本会话允许', exact: true });
		const message = slot.getByText(/约 33 GB.*16 GB/);
		const confirmed = slot.getByText(/本会话的命令可以使用更多内存/);
		await open('Host A');
		await menu.press('Enter');
		await expect(page.getByRole('menu').last()).toBeVisible();
		const popup = page.locator('.ash-context-view').filter({ has: page.getByRole('menu').last() });
		expect(Math.abs((await popup.boundingBox())!.x - (await menu.boundingBox())!.x)).toBeLessThanOrEqual(1);
		await expect(page.getByText('资源保护', { exact: true })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(allow).toHaveCount(0);
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.stopForMemory('Host A'));
		await expect(message).toBeVisible();
		await expect(page.getByText(/约 33 GB.*16 GB/)).toHaveCount(1);
		await expect(allow).toBeEnabled();
		await open('Host B');
		await expect(message).toBeHidden();
		await expect(allow).toHaveCount(0);
		await open('Host A');
		await allow.press('Enter');
		await expect(confirmed).toBeVisible();
		await expect(message).toHaveCount(0);
		await expect(allow).toHaveCount(0);
		await expect(page.getByText('恢复保护', { exact: true })).toHaveCount(0);
		await open('Host B');
		await expect(confirmed).toBeHidden();
		await open('Host A');
		await expect(confirmed).toBeVisible();
	});

	test('Session resource protection restores a background stop in Chat and never reruns the command', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&sessionMode=chat&sidebarGroups&projectPicker&resourceProtection&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const chat = page.locator('[data-part="sidebar"]').getByRole('button', { name: 'Task from Host B', exact: true });
		await expect(chat).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.stopForMemory('Host B'));
		await expect(page.getByText(/33 GB.*16 GB/)).toHaveCount(0);
		await chat.click();
		const slot = page.locator('.ash-sessions-chat-slot.active');
		await expect(slot.getByText(/33 GB.*16 GB/)).toBeVisible();
		await slot.getByRole('button', { name: 'Allow in this session', exact: true }).click();
		await expect(slot.getByText(/Ask Ash to run the command again/)).toBeVisible();
		expect(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls.filter(call => call.method === 'send' || call.method === 'queue'))).toEqual([]);
	});

	async function expectTitleHover(title: Locator, menu: Locator, hint: string) {
		const titleBounds = (await title.boundingBox())!;
		const menuBounds = (await menu.boundingBox())!;
		const content = title.page().locator('.ash-sessions-titlebar-session-content');
		expect(titleBounds.x - (await content.boundingBox())!.x).toBeCloseTo(8);
		expect(menuBounds.x).toBeCloseTo(titleBounds.x + titleBounds.width);
		expect(menuBounds.y).toBeCloseTo(titleBounds.y);
		expect(menuBounds.height).toBe(titleBounds.height);
		expect(menuBounds.width).toBe(menuBounds.height);
		await title.hover();
		await expect(title.page().getByRole('tooltip')).toHaveText(hint);
		const background = await title.evaluate(node => getComputedStyle(node).backgroundColor);
		await expect(menu).not.toHaveCSS('background-color', background);
		await menu.hover();
		await expect(title).not.toHaveCSS('background-color', background);
		await expect(menu).toHaveCSS('background-color', background);
	}

	test('Code New hides the draft title and only the open conversation is selected in Chinese', async function () {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&locale=zh-CN&inheritWorkspace');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const newSession = page.locator('[data-action-id="sessions.newSession"] button');
		const tree = page.locator('.ash-sessions-list:visible').getByRole('tree');
		const row = tree.getByRole('treeitem', { name: 'Task from Host A', exact: true });
		const conversation = row.getByRole('button', { name: 'Task from Host A', exact: true });
		const sessionTitle = page.locator('.ash-sessions-titlebar-widget');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await expect(newSession).toHaveAccessibleName('新建会话');
		await newSession.click();
		await expect(newSession).toHaveAttribute('aria-current', 'page');
		await expect(newSession.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'add-large');
		await expect(sessionTitle).toBeHidden();
		await row.hover({ position: { x: 2, y: 16 } });
		const transparent = 'rgba(0, 0, 0, 0)';
		await expect(row).not.toHaveCSS('background-color', transparent);
		await expect(conversation).toHaveCSS('background-color', transparent);
		const rowBounds = (await row.boundingBox())!;
		const treeBounds = (await tree.boundingBox())!;
		const trailingInset = await row.evaluate(element => parseFloat(getComputedStyle(element).marginInlineEnd));
		expect(rowBounds.x + rowBounds.width + trailingInset).toBeCloseTo(treeBounds.x + treeBounds.width);
		await row.click({ position: { x: 2, y: 16 } });
		await expect(row).not.toHaveCSS('background-color', transparent);
		await conversation.click();
		await expect(conversation).toHaveAttribute('aria-current', 'page');
		await expect(row).toHaveAttribute('aria-selected', 'true');
		await expect(newSession).not.toHaveAttribute('aria-current');
		await expect(newSession.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'add-large');
		const title = sessionTitle.locator('.ash-sessions-titlebar-conversation-title');
		const more = sessionTitle.getByRole('button', { name: '更多会话操作（Task from Host A）', exact: true });
		await expect(title).toHaveText('Task from Host A');
		await expect(more).toBeVisible();
		await expectTitleHover(title, more, '双击重命名');
		await newSession.click();
		await expect(page.locator('.ash-sessions-chat-slot.active .ash-sessions-environment-picker')).toContainText('Host A');
		await expect(page.locator('.ash-sessions-chat-slot.active .ash-sessions-workspace-picker')).toContainText('inherited-project');
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`sidebar group headings reserve hover previews for projects (${locale})`, async () => {
			const { page } = browserTests;
			await page.goto(`/sessions.html?projectCreation&projectSidebarTree&pinnedProject=g-p-research&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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
			await page.goto(`/sessions.html?search&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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
			await page.goto(`/sessions.html?catalog&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'More', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Customize Sidebar', exact: true });
		const search = dialog.getByRole('button', { name: 'Search', exact: true });
		await search.hover();
		await expect(dialog.locator('.ash-sidebar-item').filter({ hasText: 'Search' })).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(search).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	});

	test('sidebar customization scrolls only its body in a short window', async () => {
		const { page } = browserTests;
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

	test('API Keys opens its settings page from Accounts', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?catalog&apiKeys');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.getByRole('button', { name: 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: 'API Keys', exact: true }).click();
		const settings = page.getByRole('region', { name: 'Settings', exact: true });
		await expect(settings.getByRole('heading', { name: 'API Keys', level: 1 })).toBeVisible();
		await expect(settings.locator('[data-settings-tree-item-id^="models.subscriptions."]')).toHaveCount(0);
		const add = page.getByRole('button', { name: 'New provider', exact: true });
		await add.click();
		await page.getByRole('menuitem', { name: 'Custom', exact: true }).click();
		const dialog = page.locator('.ash-settings-form-dialog[open]');
		await expect(dialog.getByRole('button', { name: 'Test connection' })).toBeDisabled();
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(add).toBeFocused();
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Models', exact: true }).click();
		await expect(add).toHaveCount(0);
		await expect(settings.locator('[data-settings-tree-item-id^="models.subscriptions."]')).toHaveCount(0);
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Subscriptions', exact: true }).click();
		await expect(settings.getByRole('heading', { name: 'Subscriptions', level: 1 })).toBeVisible();
	});

	test('account menu logs out only the confirmed subscription account and retries failures', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?catalog&subscriptionLogout');
		await page.locator('body[data-ready="true"]').waitFor();
		const accounts = page.getByRole('button', { name: 'Accounts', exact: true });
		const menu = page.locator('.ash-sessions-account-menu');
		const logout = menu.getByRole('menuitem', { name: 'Log out', exact: true });
		const dialog = page.getByRole('dialog', { name: 'Log out?', exact: true });
		const submit = dialog.getByRole('button', { name: 'Log out', exact: true });
		const calls = () => page.evaluate(() => window.ashSessionsIntegration.subscriptionLogouts);
		await accounts.click();
		await expectAccountMenuAlignment(menu, accounts);
		await expect(menu.getByRole('separator')).toHaveCount(1);
		await expect(menu.getByRole('menuitem').last()).toHaveText('Log out');
		const help = menu.getByRole('menuitem', { name: 'Help', exact: true });
		const line = (await menu.getByRole('separator').boundingBox())!;
		expect(line.y).toBeGreaterThan((await help.boundingBox())!.y);
		expect(line.y).toBeLessThan((await logout.boundingBox())!.y);
		await expect(logout.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'sign-out');
		await page.screenshot({ path: info.outputPath('subscription-menu.png') });
		await logout.click();
		await expect(dialog.getByRole('checkbox')).toHaveCount(2);
		await expect(submit).toBeDisabled();
		const personal = dialog.getByRole('checkbox', { name: /personal@example\.com/u });
		const work = dialog.getByRole('checkbox', { name: /work@example\.com/u });
		await expect(personal).toBeFocused();
		await page.keyboard.press('Space');
		await expect(personal).toBeChecked();
		await expect(submit).toBeEnabled();
		await page.keyboard.press('Space');
		await expect(submit).toBeDisabled();
		await page.keyboard.press('Tab');
		await expect(work).toBeFocused();
		await page.keyboard.press('Space');
		await expect(work).toBeChecked();
		await expect(dialog.locator('.ash-checkbox-checkmark:visible')).toHaveCount(1);
		await expect(submit).toBeEnabled();
		await page.screenshot({ path: info.outputPath('subscription-logout.png') });
		await page.keyboard.press('Escape');
		await expect(accounts).toBeFocused();
		expect(await calls()).toEqual([]);
		await accounts.click();
		await logout.click();
		await work.check();
		expect(await calls()).toEqual([]);
		await submit.click();
		await expect(dialog.getByRole('alert')).toContainText('Could not disconnect ChatGPT');
		await expect(work).toBeChecked();
		await submit.click();
		await expect(accounts).toBeFocused();
		expect(await calls()).toEqual(['chatgpt-subscription/work', 'chatgpt-subscription/work']);
		await accounts.click();
		await logout.click();
		await expect(dialog.getByRole('checkbox')).toHaveCount(0);
		await expect(dialog).toContainText('personal@example.com');
		await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
		await submit.click();
		await expect(dialog).toBeHidden();
		await accounts.click();
		await expect(menu).toBeVisible();
		await expect(logout).toHaveCount(0);
		await expect(menu.getByRole('separator')).toHaveCount(0);
	});

	test('account menu retries a single logout and ignores a confirmation for an account that disappeared', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?catalog&subscriptionLogout=work');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.getByRole('button', { name: 'Accounts', exact: true }).click();
		const logout = page.getByRole('menuitem', { name: 'Log out', exact: true });
		await logout.click();
		const dialog = page.getByRole('dialog', { name: 'Log out?' });
		await expect(dialog).toContainText('work@example.com');
		const submit = dialog.getByRole('button', { name: 'Log out', exact: true });
		await submit.click();
		await expect(dialog).toHaveAccessibleDescription(/Could not disconnect ChatGPT/);
		await expect(dialog).toContainText('work@example.com');
		expect(await page.evaluate(() => window.ashSessionsIntegration.subscriptionLogouts)).toEqual(['chatgpt-subscription/work']);
		await page.evaluate(() => window.ashSessionsIntegration.removeWorkSubscription!());
		await submit.click();
		await expect(dialog).toBeHidden();
		expect(await page.evaluate(() => window.ashSessionsIntegration.subscriptionLogouts)).toEqual(['chatgpt-subscription/work']);
	});

	test('account menu keeps only failed accounts checked after a partial logout', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?catalog&subscriptionLogout');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.getByRole('button', { name: 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Log out', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Log out?', exact: true });
		const submit = dialog.getByRole('button', { name: 'Log out', exact: true });
		await dialog.getByText('personal@example.com').click();
		await dialog.getByText('work@example.com').click();
		await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(2);
		await submit.click();
		await expect(dialog.getByRole('alert')).toContainText('Could not disconnect ChatGPT');
		await expect(dialog.getByRole('checkbox')).toHaveCount(1);
		await expect(dialog.getByRole('checkbox', { name: /work@example\.com/u })).toBeChecked();
		await submit.click();
		await expect(dialog).toBeHidden();
		expect(await page.evaluate(() => window.ashSessionsIntegration.subscriptionLogouts)).toEqual([
			'chatgpt-subscription/personal', 'chatgpt-subscription/work', 'chatgpt-subscription/work',
		]);
	});

	test('account menu logs out of multiple subscription providers together', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?catalog&subscriptionLogout=mixed');
		await page.locator('body[data-ready="true"]').waitFor();
		const accounts = page.getByRole('button', { name: 'Accounts', exact: true });
		await accounts.click();
		await page.getByRole('menuitem', { name: 'Log out', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Log out?', exact: true });
		await dialog.getByRole('checkbox', { name: /personal@example\.com/u }).check();
		await dialog.getByRole('checkbox', { name: 'Kimi Desktop' }).check();
		await expect(dialog.locator('.ash-checkbox-checkmark:visible')).toHaveCount(2);
		await page.mouse.move(0, 0);
		await page.screenshot({ path: info.outputPath('subscription-multiple.png') });
		expect(await page.evaluate(() => window.ashSessionsIntegration.subscriptionLogouts)).toEqual([]);
		await dialog.getByRole('button', { name: 'Log out', exact: true }).click();
		await expect(accounts).toBeFocused();
		expect(await page.evaluate(() => window.ashSessionsIntegration.subscriptionLogouts)).toEqual(['chatgpt-subscription/personal', 'kimi-desktop/false']);
	});

	test('account menu confirms logout in Chinese and disconnects only desktop subscription reuse', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?catalog&subscriptionLogout=desktop&locale=zh-CN');
		await page.locator('body[data-ready="true"]').waitFor();
		const accounts = page.getByRole('button', { name: '账户', exact: true });
		const logout = page.getByRole('menuitem', { name: '退出登录', exact: true });
		const dialog = page.getByRole('dialog', { name: '确认退出？', exact: true });
		await accounts.click();
		await logout.click();
		await expect(dialog).toContainText('Kimi Desktop');
		await expect(dialog.getByRole('checkbox')).toHaveCount(0);
		await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
		await page.screenshot({ path: info.outputPath('subscription-logout-zh.png') });
		await dialog.getByRole('button', { name: '取消' }).click();
		await expect(accounts).toBeFocused();
		await accounts.click();
		await logout.click();
		await dialog.getByRole('button', { name: '退出', exact: true }).click();
		await expect(dialog).toBeHidden();
		expect(await page.evaluate(() => window.ashSessionsIntegration.subscriptionLogouts)).toEqual(['kimi-desktop/false']);
	});

	async function captureCheckedBox(viewportWidth: number, margin = 0) {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: viewportWidth, height: 800 });
		await page.getByRole('button', { name: 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Log out', exact: true }).click();
		const input = page.getByRole('checkbox', { name: 'Kimi Desktop' });
		await input.check();
		await expect(input).toBeChecked();
		await input.blur(); // Keep the blue focus outline out of the pixel measurement.
		await page.mouse.move(0, 0);
		await page.evaluate(() => document.fonts.ready);
		const { x, y, width, height } = (await input.boundingBox())!;
		// A fractional clip would introduce its own rounding.
		const clip = { x: Math.round(x) - margin, y: Math.round(y) - margin, width: width + 2 * margin, height: height + 2 * margin };
		const pixels = await page.screenshot({ clip, path: info.outputPath(`checkbox-${viewportWidth}.png`) });
		await page.keyboard.press('Escape');
		return pixels;
	}

	suite('High-density account menu', () => {
		browserTests.use({ deviceScaleFactor: 2 });

		test('the checked box paints identically at whole and half-pixel positions', async () => {
			const { page } = browserTests;
			await page.goto('/sessions.html?catalog&subscriptionLogout=mixed');
			await page.locator('body[data-ready="true"]').waitFor();
			const even = await captureCheckedBox(1140);
			const odd = await captureCheckedBox(1141);
			expect(odd.equals(even), 'The checkmark shifted relative to the box').toBe(true);
		});
	});

	suite('Fractional-density account menu', () => {
		browserTests.use({ deviceScaleFactor: 1.25 });

		test('the checked box centers the mark inside 25 physical pixels', async () => {
			const { page } = browserTests;
			await page.goto('/sessions.html?catalog&subscriptionLogout=mixed');
			await page.locator('body[data-ready="true"]').waitFor();
			for (const width of [1140, 1141]) {
				// Leave room for rounding at the edges of Playwright's screenshot clip.
				const screenshot = await captureCheckedBox(width, 2);
				const gaps = await page.evaluate(async bytes => {
					const image = await createImageBitmap(new Blob([Uint8Array.from(bytes)]));
					const { width, height } = image;
					const context = new OffscreenCanvas(width, height).getContext('2d')!;
					context.drawImage(image, 0, 0);
					image.close();
					const { data } = context.getImageData(0, 0, width, height);
					// Measure the white mark against the painted blue box, ignoring rounded corners.
					const bounds = (inset: number, white: boolean) => {
						const xs: number[] = [];
						const ys: number[] = [];
						for (let y = inset; y < height - inset; y++) {
							for (let x = inset; x < width - inset; x++) {
								if ((data[(y * width + x) * 4] > 145) === white) {
									xs.push(x);
									ys.push(y);
								}
							}
						}
						if (!xs.length) throw new Error(white ? 'Missing checkmark' : 'Missing checkbox');
						return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
					};
					const box = bounds(0, false);
					const mark = bounds(6, true);
					return {
						width: box.right - box.left + 1, height: box.bottom - box.top + 1,
						left: mark.left - box.left, right: box.right - mark.right,
						top: mark.top - box.top, bottom: box.bottom - mark.bottom,
					};
				}, [...screenshot]);
				expect(gaps).toMatchObject({ width: 25, height: 25 });
				expect(gaps.left).toBe(gaps.right);
				expect(gaps.top).toBe(gaps.bottom);
			}
		});
	});

	test('account menu retires a pending confirmation if the selected account disappears', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?catalog&subscriptionLogout&locale=zh-CN');
		await page.locator('body[data-ready="true"]').waitFor();
		const accounts = page.getByRole('button', { name: '账户', exact: true });
		const logout = page.getByRole('menuitem', { name: '退出登录', exact: true });
		const dialog = page.getByRole('dialog', { name: '确认退出？', exact: true });
		await accounts.click();
		await logout.click();
		const work = dialog.getByRole('checkbox', { name: /work@example\.com/u });
		const box = (await work.boundingBox())!;
		expect(box).toMatchObject({ width: 20, height: 20 });
		await expect(work).toHaveCSS('border-radius', '6px');
		const border = await work.evaluate(input => getComputedStyle(input).borderTopColor);
		await work.hover();
		await expect(work).not.toHaveCSS('border-top-color', border);
		await work.check();
		const mark = dialog.locator('.ash-checkbox-checkmark:visible');
		await expect(work).toHaveCSS('background-color', 'rgb(35, 112, 205)');
		expect(await work.boundingBox()).toEqual(box);
		expect(await mark.boundingBox()).toEqual(box);
		await expect(mark).toHaveCSS('font-size', '16px');
		await page.mouse.move(0, 0);
		await page.screenshot({ path: info.outputPath('subscription-accounts-zh.png') });
		await page.setViewportSize({ width: 360, height: 330 });
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await expect(page.locator('html')).toHaveAttribute('data-color-theme', theme);
			if (!theme.includes('high-contrast')) {
				await expect(work).toHaveCSS('background-color', 'rgb(37, 125, 224)');
				await expect(work).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
				await expect(mark).toHaveCSS('color', 'rgb(255, 255, 255)');
				await expect(dialog.getByRole('checkbox', { checked: false })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			}
			await expect(dialog.getByRole('button', { name: '退出', exact: true })).toBeInViewport();
			expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
			await page.screenshot({ path: info.outputPath('subscription-' + theme + '.png') });
		}
		await page.evaluate(() => window.ashSessionsIntegration.removeWorkSubscription!());
		await expect(dialog).toBeHidden();
		expect(await page.evaluate(() => window.ashSessionsIntegration.subscriptionLogouts)).toEqual([]);
	});

	async function expectMenuSurface(surface: Locator): Promise<void> {
		await expect(surface).toHaveCSS('border-radius', '12px');
		const theme = await surface.page().locator('html').getAttribute('data-color-scheme');
		await expect(surface).toHaveCSS('border-width', theme === 'light' ? '0px' : '1px');
		if (theme === 'hcDark' || theme === 'hcLight') {
			await expect(surface).toHaveCSS('box-shadow', 'none');
			await expect(surface).toHaveCSS('border-style', 'solid');
		} else if (theme === 'dark') {
			await expect(surface).toHaveCSS('box-shadow', /inset, .*0px 2px 8px -2px, .*0px 16px 40px -10px/);
		} else {
			await expect(surface).toHaveCSS('box-shadow', /0px 8px 24px .*0px 2px 6px/);
			if (theme === 'light') await expect(surface).toHaveCSS('box-shadow', /0px 0px 0px 1px/);
		}
	}

	test('account menu keeps its edge, icon alignment and footer gap across themes', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?catalog&subscriptionLogout&locale=zh-CN');
		await page.locator('body[data-ready="true"]').waitFor();
		const accounts = page.getByRole('button', { name: '账户', exact: true });
		const menu = page.locator('.ash-sessions-sidebar-account-menu');
		const surface = menu.locator('..');
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await expect(page.locator('html')).toHaveAttribute('data-color-theme', theme);
			await accounts.click();
			await expectAccountMenuAlignment(menu, accounts);
			const settings = menu.getByRole('menuitem', { name: '设置', exact: true });
			const icon = (await settings.locator('.ash-menu-leading-slot').boundingBox())!;
			const label = (await settings.locator('.ash-button-label').boundingBox())!;
			const divider = (await menu.getByRole('separator').boundingBox())!;
			expect(divider.x - icon.x).toBeCloseTo(2);
			expect(label.x - icon.x - icon.width).toBeCloseTo(8);
			await expectMenuSurface(surface);
			if (theme === 'ash-light') await expect(settings).toHaveCSS('color', 'rgb(26, 26, 26)');
			if (theme.includes('high-contrast')) {
				await expect(surface).toHaveCSS('border-color', await menu.getByRole('separator').evaluate(el => getComputedStyle(el).borderBottomColor));
			}
			await page.screenshot({ path: info.outputPath(`account-menu-${theme}.png`) });
			await page.keyboard.press('Escape');
			await expect(accounts).toBeFocused();
		}
	});

	test('account menu keeps a single highlight when switching between pointer and keyboard', async () => {
		const { page } = browserTests;
		const accounts = page.getByRole('button', { name: 'Accounts', exact: true });
		await accounts.click();
		const menu = page.locator('.ash-sessions-account-menu');
		await expect(menu).toBeVisible();
		await accounts.click();
		await expect(menu).toBeHidden();
		await expect(accounts).toHaveAttribute('aria-expanded', 'false');
		await accounts.click();
		const openIde = menu.getByRole('menuitem', { name: 'Open IDE', exact: true });
		const highlighted = () => menu.getByRole('menuitem').evaluateAll(rows =>
			rows.filter(row => getComputedStyle(row).backgroundColor !== 'rgba(0, 0, 0, 0)').map(row => row.getAttribute('aria-label')));
		await expect(menu).toBeFocused();
		expect(await highlighted()).toEqual([]);
		await openIde.hover();
		await expect(menu).toBeFocused();
		await expect(menu.locator('.focused > button')).toHaveAccessibleName('Open IDE');
		expect(await highlighted()).toEqual(['Open IDE']);
		await page.keyboard.press('ArrowUp');
		await expect(menu.getByRole('menuitem', { name: 'API Keys', exact: true })).toBeFocused();
		expect(await highlighted()).toEqual(['API Keys']);
		await page.keyboard.press('ArrowUp');
		await expect(menu.getByRole('menuitem', { name: 'Settings', exact: true })).toBeFocused();
		expect(await highlighted()).toEqual(['Settings']);
		await page.keyboard.press('Escape');
		await expect(accounts).toBeFocused();
	});

	async function expectAccountMenuAlignment(menu: Locator, accounts: Locator): Promise<void> {
		await expect(menu).toBeVisible();
		const bounds = (await menu.locator('..').boundingBox())!;
		const button = (await accounts.boundingBox())!;
		const toolbar = (await menu.page().locator('.ash-sessions-sidebar-footer').getByRole('toolbar').boundingBox())!;
		expect(bounds.x).toBeCloseTo(button.x);
		expect(bounds.x + bounds.width).toBeCloseTo(toolbar.x + toolbar.width);
		expect(button.y - bounds.y - bounds.height).toBeCloseTo(6, 0);
	}

	test('sidebar preview keeps the account menu anchor and restores keyboard focus on Escape', async () => {
		const { page } = browserTests;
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
		await page.goto('/sessions.html?multiHost&sessionMode=chat&sidebarGroups&projectPicker&pinnedProject=search-project');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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

	test('F opens the Code Fork submenu and focuses the first branch option', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&nestedDraft');
		await page.locator('body[data-ready="true"]').waitFor();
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
		await page.goto('/sessions.html?multiHost&sessionMode=chat');
		await page.locator('body[data-ready="true"]').waitFor();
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

	test('The conversation title menu shows leading icons only at the top level', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 740, height: 680 });
		await page.goto('/sessions.html?multiHost&sessionMode=chat');
		await page.locator('[data-part="sidebar"]').getByRole('button', { name: 'Task from Host B', exact: true }).click();
		const more = page.locator('.ash-sessions-titlebar-more:visible');
		const item = (name: string) => page.getByRole('menuitem', { name, exact: true });
		const copy = item('Copy');
		const copyMenu = page.getByRole('menu', { name: 'Copy', exact: true });
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await more.press('Enter');
			await expect(item('Move to new window').locator('.ash-menu-leading-slot [data-ash-icon-id="open-in-window"]')).toBeVisible();
			await expect(item('Share chat').locator('.ash-menu-leading-slot [data-ash-icon-id="share"]')).toBeVisible();
			await expect(item('Delete').locator('.ash-menu-leading-slot [data-ash-icon-id="trash"]')).toHaveCSS('color', await item('Delete').evaluate(row => getComputedStyle(row).color));
			await expect(copy.locator('.ash-menu-leading-slot [data-ash-icon-id="copy-large"]')).toBeVisible();
			await copy.press('ArrowRight');
			await expect(copyMenu.getByRole('menuitem').first()).toBeFocused();
			await expect(copyMenu.locator('.ash-menu-leading-slot, .ash-menu-action-icon')).toHaveCount(0);
			await page.keyboard.press('ArrowLeft');
			await expect(copy).toBeFocused();
			await page.keyboard.press('Escape');
			await expect(more).toBeFocused();
		}
	});

	test('Open in new window opens the clicked sidebar chat while Your library stays visible', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?multiHost&sessionMode=chat&sidebarGroups&projectPicker');
		await page.locator('body[data-ready="true"]').waitFor();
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

	test('Top navigation keeps search reachable when collapsed and scrolls above the sidebar list', async () => {
		const { page } = browserTests;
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

	test('Product pages show the shared editor area background', async function () {
		const { page } = browserTests;
		const navigation = page.locator('.ash-sessions-activity-content');
		const editorHost = page.locator('.ash-desktop-editor');
		const modes = page.locator('.ash-window-mode-control');
		const titlebar = page.locator('[data-part="titlebar"]');
		const assertSurface = async (selector: string, theme: string) => {
			const pageSurface = editorHost.locator(selector);
			await expect(pageSurface).toBeVisible();
			const backgroundOwner = await pageSurface.evaluate(element => {
				for (let current: Element | null = element; current; current = current.parentElement) {
					if (getComputedStyle(current).backgroundColor !== 'rgba(0, 0, 0, 0)') {
						return current.classList.contains('ash-desktop-editor');
					}
				}
				return false;
			});
			expect(backgroundOwner, `${selector} uses the editor area background in ${theme}`).toBe(true);
			await expect(pageSurface).not.toHaveCSS('color', await editorHost.evaluate(element => getComputedStyle(element).backgroundColor));
		};
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			for (const [label, selector] of [['Projects', '.ash-projects'], ['Your library', '.ash-library'], ['Customize', '.ash-customize']]) {
				await navigation.getByRole('button', { name: label, exact: true }).click();
				await assertSurface(selector, theme);
			}
			await modes.getByRole('button', { name: 'Code', exact: true }).click();
			await navigation.getByRole('button', { name: 'Discussions', exact: true }).click();
			await expect(editorHost.locator('.ash-contacts-editor')).toBeVisible();
			await expect(titlebar).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(titlebar).toHaveCSS('background-image', 'none');
			await titlebar.getByRole('button', { name: 'Back', exact: true }).click();
			await modes.getByRole('button', { name: 'Ash', exact: true }).click();
		}
	});

	test('Agent Window shortcuts track registrations outside the current focus in both views', async () => {
		const { page } = browserTests;
		const accounts = page.getByRole('button', { name: 'Accounts', exact: true });
		const register = (enabled: boolean) => page.evaluate(value => window.ashSessionsIntegration.setTestShortcut(value), enabled);
		const command = 'fixture.unclassifiedShortcut';
		await accounts.click();
		await page.getByRole('menuitem', { name: 'Help', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Shortcuts', exact: true }).click();
		const modal = page.getByRole('dialog', { name: 'Agent Window Keyboard Shortcuts' });
		const search = modal.getByRole('searchbox');
		await search.fill(command);
		const row = modal.getByRole('listitem');
		await expect(row).toHaveCount(0);
		await register(true);
		await expect(modal.getByRole('heading', { name: 'Other' })).toBeVisible();
		await expect(row).toHaveText(/Unclassified Shortcut/);
		await expect(row.locator('kbd')).toHaveCount(2);
		await expect(search).toBeFocused();
		await register(false);
		await expect(row).toHaveCount(0);
		await search.press('Escape');
		await search.press('Escape');
		await accounts.click();
		await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
		const navigation = sessionsSettingsNavigation(page.locator('.ash-sessions-settings'));
		await navigation.getByRole('button', { name: 'Desktop app', exact: true }).click();
		await page.getByRole('button', { name: 'Manage keyboard shortcuts' }).click();
		await navigation.getByRole('searchbox').fill(command);
		const setting = page.locator('.ash-settings-shortcut-row').filter({ hasText: 'Unclassified Shortcut' });
		await expect(setting).toHaveCount(0);
		await register(true);
		await expect(setting).toHaveCount(1);
		await register(false);
		await expect(setting).toHaveCount(0);
	});

	for (const locale of ['en', 'zh-CN']) test(`Agent Window shortcuts open from Accounts (${locale})`, async function () {
		const { page, info } = browserTests;
		const chinese = locale === 'zh-CN';
		if (chinese) await page.goto('/sessions.html?catalog&locale=zh-CN');
		const titlebar = page.locator('.ash-sessions-titlebar');
		const searchTrigger = titlebar.getByRole('button', { name: chinese ? '全局搜索' : 'Global Search', exact: true });
		const sidebar = page.locator('[data-part="sidebar"]');
		const toggleSidebar = titlebar.locator('[data-action-id="ash.sessions.toggleSidebar"] button');
		await toggleSidebar.click();
		await expect(sidebar).toBeHidden();
		await searchTrigger.press('Enter');
		const sidebarSearch = page.locator('.ash-sessions-search-dialog');
		const searchPresentation = (field: Locator) => field.evaluate(element => {
			const style = getComputedStyle(element);
			const dialog = element.closest('dialog')!.getBoundingClientRect();
			const rect = element.getBoundingClientRect();
			return {
				top: rect.top - dialog.top, left: rect.left - dialog.left,
				height: rect.height, border: style.border, background: style.backgroundColor, font: style.font,
			};
		});
		const sidebarField = sidebarSearch.getByRole('combobox');
		await expect(sidebarField).toBeFocused();
		const presentation = await searchPresentation(sidebarField);
		await sidebarField.press('Escape');
		await expect(searchTrigger).toBeFocused();
		await toggleSidebar.click();
		await expect(sidebar).toBeVisible();
		const accounts = page.getByRole('button', { name: chinese ? '账户' : 'Accounts', exact: true });
		const label = chinese ? '快捷键' : 'Shortcuts';
		await accounts.press('Enter');
		const footer = page.locator('.ash-sessions-sidebar-footer');
		const menu = page.locator('.ash-sessions-sidebar-account-menu');
		await expectAccountMenuAlignment(menu, accounts);
		const help = menu.getByRole('menuitem', { name: chinese ? '帮助' : 'Help', exact: true });
		const menuItem = page.getByRole('menuitem', { name: label, exact: true });
		await expect(menuItem).toHaveCount(0);
		await page.keyboard.press('End');
		await expect(help).toBeFocused();
		await page.keyboard.press('ArrowRight');
		await expect(menuItem).toBeFocused();
		await page.keyboard.press('ArrowLeft');
		await expect(help).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(accounts).toBeFocused();
		const width = (await footer.boundingBox())!.width;
		await page.locator('.ash-primary-sidebar-sash').press('ArrowRight');
		await expect.poll(async () => (await footer.boundingBox())!.width).toBeGreaterThan(width);
		await accounts.click();
		await expectAccountMenuAlignment(menu, accounts);
		await help.hover();
		await expect(menuItem.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'record-keys');
		expect((await menuItem.boundingBox())!.y).toBeCloseTo((await help.boundingBox())!.y, 0);
		await page.screenshot({ path: info.outputPath('sessions-sidebar-account-menu.png') });
		await menuItem.press('Enter');
		const modal = page.getByRole('dialog', { name: chinese ? 'Agent 窗口快捷键' : 'Agent Window Keyboard Shortcuts' });
		const shortcuts = modal.getByRole('region');
		const search = modal.getByRole('searchbox', { name: chinese ? '搜索 Agent 窗口快捷键' : 'Search Agent Window shortcuts' });
		await expect(search).toBeFocused();
		expect(await searchPresentation(search)).toEqual(presentation);
		await expect(modal.getByRole('button')).toHaveCount(1);
		await search.press('Tab');
		await expect(modal.getByRole('button', { name: chinese ? '关闭' : 'Close', exact: true })).toBeFocused();
		await page.keyboard.press('Tab');
		const tabs = modal.getByRole('tablist', { name: chinese ? '快捷键分类' : 'Shortcut categories' });
		const all = tabs.getByRole('tab', { name: chinese ? '全部' : 'All', exact: true });
		const general = tabs.getByRole('tab', { name: chinese ? '通用' : 'General', exact: true });
		const diff = tabs.getByRole('tab', { name: chinese ? '差异' : 'Diff', exact: true });
		const apps = tabs.getByRole('tab', { name: chinese ? '应用' : 'Apps', exact: true });
		await expect(all).toBeFocused();
		await expect(all).toHaveAttribute('aria-selected', 'true');
		await all.press('ArrowRight');
		await expect(general).toBeFocused();
		await expect(all).toHaveAttribute('aria-selected', 'true');
		await general.press('Enter');
		await expect(modal.getByRole('tabpanel')).toHaveAccessibleName(chinese ? '通用' : 'General');
		await expect(shortcuts.getByRole('heading')).toHaveCount(0);
		const generalList = shortcuts.getByRole('list');
		await expect(generalList).toHaveCount(1);
		await expect(generalList.getByRole('listitem').filter({ hasText: chinese ? '切换终端' : 'Toggle terminal' })).toBeVisible();
		await expect(generalList.getByRole('listitem').filter({ hasText: chinese ? '移动焦点所在的 Code 工具窗格' : 'Move a focused Code tool pane' })).toBeVisible();
		for (const [title, key] of [
			[chinese ? '搜索会话文件' : 'Search Session Files', 'P'],
			[chinese ? '新建文件' : 'New File', 'N'],
			[chinese ? '全局搜索' : 'Global Search', 'K'],
		] as const) {
			const fileShortcut = generalList.getByRole('listitem').filter({ hasText: title });
			await expect(fileShortcut).toHaveCount(1);
			await expect(fileShortcut.getByRole('img', { name: new RegExp(String.raw`\b${key}\b`, 'i') })).toHaveCount(1);
		}
		await general.press('ArrowDown');
		await expect(search).toBeFocused();
		const terminalRow = shortcuts.getByRole('listitem').filter({ hasText: chinese ? /^切换终端/u : /^Toggle terminal/u });
		await search.fill(chinese ? '切换终端' : 'toggle terminal');
		await expect(terminalRow).toHaveCount(1);
		await apps.click();
		await expect(search).toHaveValue(chinese ? '切换终端' : 'toggle terminal');
		await expect(shortcuts.getByRole('listitem')).toHaveCount(0);
		await diff.click();
		await search.fill(chinese ? '转到下一个更改' : 'go to next change');
		await expect(shortcuts.getByRole('heading')).toHaveCount(0);
		await expect(shortcuts.getByRole('listitem')).toHaveText(chinese ? /转到下一个更改/ : /Go to Next Change/);
		await expect(shortcuts.getByRole('listitem').locator('kbd')).not.toHaveCount(0);
		await search.fill(chinese ? '切换终端' : 'toggle terminal');
		await all.click();
		await expect(terminalRow).toHaveCount(1);
		await search.press('Escape');
		await all.focus();
		await page.keyboard.press('Tab');
		await expect(shortcuts).toBeFocused();
		const scrollRail = shortcuts.locator('.ash-scrollbar-track-vertical');
		await expect(scrollRail).toBeVisible();
		const headings = shortcuts.getByRole('heading');
		const headingCount = await headings.count();
		const [left, right] = await Promise.all([headings.nth(0).boundingBox(), headings.nth(1).boundingBox()]);
		expect(right!.x).toBeGreaterThan(left!.x);
		expect(right!.y).toBe(left!.y);
		const viewport = page.viewportSize()!;
		await page.setViewportSize({ width: 600, height: viewport.height });
		const [first, second] = await Promise.all([headings.nth(0).boundingBox(), headings.nth(1).boundingBox()]);
		expect(second!.x).toBe(first!.x);
		expect(second!.y).toBeGreaterThan(first!.y);
		await page.setViewportSize(viewport);
		await expect(shortcuts.getByRole('heading', { name: chinese ? '新建 Code 会话' : 'New Code Session' })).toBeVisible();
		const picker = shortcuts.getByRole('listitem').filter({ hasText: chinese ? '聚焦项目选择器' : 'Focus Project Picker' });
		await expect(picker.locator('kbd')).toHaveCount(4);
		for (const [heading, command, keyCount] of chinese ? [
			['Code 终端', '切换终端', 2],
			['设计画布', '切换到钢笔工具', 1],
			['设计图层', '移动选中的图层 10 像素', 8],
			['设计矢量编辑', '联集', 3],
			['设计文本编辑', '结束文本编辑', 3],
			['设计交互预览', '按页滚动交互预览', 2],
		] as const : [
			['Terminal in Code', 'Toggle terminal', 2],
			['Design Canvas', 'Switch to the pen tool', 1],
			['Design Layers', 'Move selected layers by ten pixels', 8],
			['Design Vector Editing', 'Union selection', 3],
			['Design Text Editing', 'Finish editing text', 3],
			['Design Interaction Preview', 'Scroll the interaction preview by a page', 2],
		] as const) {
			const group = shortcuts.getByRole('heading', { name: heading, exact: true }).locator('+ ul');
			await expect(group.getByRole('listitem').filter({ hasText: command }).locator('kbd')).toHaveCount(keyCount);
		}
		const designCanvas = shortcuts.getByRole('heading', { name: chinese ? '设计画布' : 'Design Canvas', exact: true }).locator('+ ul');
		await expect(designCanvas.getByRole('listitem').filter({ hasText: chinese ? '保存设计' : 'Save design' }).locator('kbd')).toHaveCount(2);
		await expect(designCanvas.getByText(chinese ? '保存' : 'Save', { exact: true })).toHaveCount(0);
		await shortcuts.getByRole('heading', { name: chinese ? '设计交互预览' : 'Design Interaction Preview' }).scrollIntoViewIfNeeded();
		await expect(search).toBeInViewport();
		await expect(tabs).toBeInViewport();
		const rightColumn = shortcuts.getByRole('heading', { name: chinese ? '设计图层' : 'Design Layers', exact: true }).locator('+ ul');
		expect((await rightColumn.boundingBox())!.x + (await rightColumn.boundingBox())!.width).toBeLessThanOrEqual((await scrollRail.boundingBox())!.x);
		await search.fill(chinese ? '切换终端' : 'toggle terminal');
		await expect(shortcuts.getByRole('heading', { name: chinese ? 'Code 终端' : 'Terminal in Code', exact: true })).toBeVisible();
		await expect(terminalRow).toHaveCount(1);
		await search.fill('primary+k');
		await expect(picker).toBeVisible();
		await expect(shortcuts.getByRole('listitem').filter({ hasText: chinese ? '聚焦环境选择器' : 'Focus Environment Picker' })).toBeVisible();
		await search.fill('primary + k primary + f');
		await expect(shortcuts.getByRole('heading')).toHaveText(chinese ? '新建 Code 会话' : 'New Code Session');
		await expect(shortcuts.getByRole('listitem')).toHaveCount(1);
		await expect(picker).toBeVisible();
		const mac = (await picker.locator('kbd').allTextContents()).includes('⌘');
		if (mac) {
			await search.fill('⌘ K ⌘ F');
			await expect(shortcuts.getByRole('listitem')).toHaveCount(1);
			await expect(picker).toBeVisible();
		}
		await search.fill(chinese ? '设计交互预览' : 'design interaction preview');
		await expect(shortcuts.getByRole('heading')).toHaveText(chinese ? '设计交互预览' : 'Design Interaction Preview');
		await expect(shortcuts.getByRole('listitem')).toHaveCount(3);
		await search.fill('Page Up');
		await expect(shortcuts.getByRole('listitem').filter({ hasText: chinese ? '按页滚动交互预览' : 'Scroll the interaction preview by a page' })).toBeVisible();
		await search.fill('+');
		await expect(shortcuts.getByRole('listitem')).toHaveCount(1);
		await expect(shortcuts.getByRole('listitem').filter({ hasText: chinese ? '放大' : 'Zoom in' })).toBeVisible();
		await search.fill(chinese ? '拆分编辑器' : 'split editor');
		await expect(shortcuts.getByRole('listitem').filter({ hasText: chinese ? '拆分编辑器' : 'Split Editor' })).toBeVisible();
		const modelPickerTitle = chinese ? '聊天：打开模型选择器' : 'Chat: Open Model Picker';
		const pickerQueries = ['workbench.action.chat.openModelPicker', chinese ? '选择推理强度' : 'Select effort', mac ? '⌥⌘.' : 'Ctrl+Alt+.'];
		for (const query of pickerQueries) {
			await search.fill(query);
			await expect(shortcuts.getByRole('listitem').filter({ hasText: modelPickerTitle }).locator('kbd')).toHaveCount(3);
		}
		await search.fill('workbench.action.chat.openAgentPicker');
		await expect(shortcuts.getByRole('heading')).toHaveCount(0);
		await expect(shortcuts.getByText(chinese ? '没有符合搜索条件的 Agent 窗口快捷键。' : 'No Agent Window shortcuts match your search.')).toBeVisible();
		await search.press('Escape');
		await expect(search).toBeFocused();
		await expect(search).toHaveValue('');
		await expect(shortcuts.getByRole('heading')).toHaveCount(headingCount);
		await page.keyboard.press('Escape');
		await expect(modal).toHaveCount(0);
		await expect(accounts).toBeFocused();
		await accounts.click();
		await page.getByRole('menuitem', { name: chinese ? '设置' : 'Settings', exact: true }).click();
		const settings = page.locator('.ash-sessions-settings');
		await expect(settings).toBeVisible();
		const navigation = sessionsSettingsNavigation(settings);
		const category = navigation.getByRole('navigation').getByRole('button', { name: chinese ? '桌面应用' : 'Desktop app', exact: true });
		const manage = settings.getByRole('button', { name: chinese ? '管理快捷键' : 'Manage keyboard shortcuts', exact: true });
		const toolbar = page.locator('.ash-sessions-settings-toolbar');
		const parent = toolbar.getByRole('button', { name: chinese ? '返回桌面应用' : 'Back to Desktop app', exact: true });
		const shortcutsTitle = chinese ? '快捷键' : 'Keyboard shortcuts';
		const heading = toolbar.getByRole('heading', { name: shortcutsTitle, level: 1, exact: true });
		await expect(navigation.getByRole('button', { name: label, exact: true })).toHaveCount(0);
		await category.click();
		await expect(manage).toHaveText(chinese ? '管理' : 'Manage');
		await page.screenshot({ path: info.outputPath('sessions-desktop-app.png') });
		await manage.press('Enter');
		await expect(category).toHaveAttribute('aria-current', 'page');
		const edit = settings.getByRole('button', { name: chinese ? /编辑.*全局搜索/ : /Edit shortcut for .*Global Search/ });
		await expect(edit).toBeVisible();
		await expect(heading).toBeFocused();
		await expect(heading).toHaveCSS('clip-path', 'none');
		await expect(settings.locator('.ash-sessions-settings-page')).toHaveAccessibleName(shortcutsTitle);
		await expect(parent).toBeVisible();
		const titleY = (await heading.boundingBox())!.y;
		expect(titleY).toBeLessThan((await settings.boundingBox())!.y);
		const scrollViewport = settings.locator('.ash-sessions-settings-page-scrollable > .ash-scrollbar-viewport');
		const searchBar = settings.locator('.ash-settings-heading-search');
		const initialY = (await searchBar.boundingBox())!.y;
		const divider = () => searchBar.evaluate(node => getComputedStyle(node, '::after').borderBottomStyle);
		const checkDividerWidth = async () => {
			const width = await scrollViewport.evaluate(node => node.clientWidth);
			expect(await searchBar.evaluate(node => parseFloat(getComputedStyle(node, '::after').width))).toBeCloseTo(width, 0);
			expect(await scrollViewport.evaluate(node => node.scrollWidth)).toBe(width);
		};
		expect(await divider()).toBe('none');
		for (const top of [1, 12, 160, 0]) {
			await scrollViewport.evaluate((node, y) => { node.scrollTop = y; }, top);
			await expect.poll(divider).toBe(top ? 'solid' : 'none');
			if (top === 160) await checkDividerWidth();
			expect((await heading.boundingBox())!.y).toBe(titleY);
			expect((await searchBar.boundingBox())!.y).toBe(initialY);
		}
		const shortcutTools = settings.getByRole('toolbar', { name: chinese ? '全局搜索' : 'Global Search', exact: true });
		const more = shortcutTools.getByRole('button', { name: chinese ? /全局搜索.*更多操作/ : /More actions for Global Search/ });
		await expect(shortcutTools.getByRole('button')).toHaveCount(2);
		await expect(edit.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'edit');
		await expect(more.locator('[data-ash-icon-id="ellipsis-large"]')).toBeVisible();
		await expect(edit.locator('.ash-icon-label-container')).toBeHidden();
		const editBox = (await edit.boundingBox())!;
		const moreBox = (await more.boundingBox())!;
		expect(editBox.width).toBe(editBox.height);
		expect(moreBox).toMatchObject({ width: editBox.width, height: editBox.height, y: editBox.y });
		expect(moreBox.x).toBeGreaterThanOrEqual(editBox.x + editBox.width);
		const shortcutRow = edit.locator('xpath=ancestor::*[contains(@class, "ash-settings-shortcut-row")]');
		const rows = settings.locator('.ash-settings-shortcut-row');
		const keycap = shortcutRow.locator('kbd').first();
		await expect(keycap).toHaveCSS('height', '24px');
		const caps = rows.locator('kbd');
		expect(await caps.allTextContents()).toEqual(expect.arrayContaining(['←', '↑', '→', '↓']));
		if (await keycap.textContent() === '⌘') {
			const letterSize = await shortcutRow.locator('kbd').last().evaluate(key => parseFloat(getComputedStyle(key).fontSize));
			for (const symbol of ['⌘', '⇧', '⌥']) {
				await expect(rows.getByText(symbol, { exact: true }).first()).toHaveCSS('font-size', `${letterSize + 1}px`);
			}
		}
		const checkKeycaps = async () => {
			const invalid = await rows.locator('kbd').evaluateAll(keys => keys.filter(key => {
				const style = getComputedStyle(key);
				const { width, height } = key.getBoundingClientRect();
				return style.borderWidth !== '0px' || style.borderRadius !== style.getPropertyValue('--ash-cornerRadius-small').trim() || style.boxShadow !== 'none'
					|| (key.textContent?.length === 1 && width !== height) || key.scrollWidth > key.clientWidth;
			}).map(key => key.textContent));
			expect(invalid).toEqual([]);
		};
		await checkKeycaps();
		await expect(shortcutTools).toHaveCSS('opacity', '0');
		const column = (await keycap.boundingBox())!.x;
		const bounds = (await shortcutRow.boundingBox())!;
		await expect(shortcutRow).toHaveClass(/\bash-configuration-setting\b/);
		expect(bounds.height).toBe(52);
		expect(Math.abs(column - (bounds.x + bounds.width / 2))).toBeLessThan(1);
		expect((await rows.first().locator('kbd').first().boundingBox())!.x).toBe(column);
		await page.screenshot({ path: info.outputPath('sessions-shortcut-settings.png') });
		await keycap.hover();
		await expect(shortcutTools).toHaveCSS('opacity', '1');
		expect((await keycap.boundingBox())!.x).toBe(column);
		await category.hover();
		await expect(shortcutTools).toHaveCSS('opacity', '0');
		await edit.focus();
		await expect(shortcutTools).toHaveCSS('opacity', '1');
		await edit.press('ArrowRight');
		await expect(more).toBeFocused();
		await more.press('Enter');
		await expect(more).toHaveAttribute('aria-expanded', 'true');
		await expect(shortcutTools).toHaveCSS('opacity', '1');
		const expectShortcutMenuIcons = async (modified: boolean) => {
			const entries = [
				[chinese ? '编辑' : 'Edit', 'edit'],
				[chinese ? '添加快捷键' : 'Add Keybinding', 'add-large'],
				[chinese ? '显示相同快捷键' : 'Show Same Keybindings', 'search-large'],
				...(modified ? [[chinese ? '重置' : 'Reset', 'discard']] : []),
				[chinese ? '移除' : 'Remove', 'trash'],
			];
			for (const [name, icon] of entries) {
				const item = page.getByRole('menuitem', { name, exact: true });
				await expect(item.locator(`.ash-menu-leading-slot [data-ash-icon-id="${icon}"]`)).toBeVisible();
			}
		};
		const removeShortcut = page.getByRole('menuitem', { name: chinese ? '移除' : 'Remove', exact: true });
		const checkRemoveHighlight = async () => {
			const { color, background } = await removeShortcut.evaluate(item => {
				const sample = document.createElement('span');
				sample.style.color = 'var(--ash-error-foreground)';
				sample.style.backgroundColor = 'color-mix(in srgb, currentColor 10%, transparent)';
				item.append(sample);
				const { color, backgroundColor } = getComputedStyle(sample);
				sample.remove();
				return { color, background: backgroundColor };
			});
			await expect(removeShortcut).toHaveCSS('color', color);
			await expect(removeShortcut.locator('[data-ash-icon-id="trash"]')).toHaveCSS('color', color);
			await expect(removeShortcut).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await page.keyboard.press('End');
			await expect(removeShortcut).toHaveCSS('background-color', background);
			await page.keyboard.press('Home');
			await expect(page.getByRole('menuitem').first()).not.toHaveCSS('color', color);
			await removeShortcut.hover();
			await expect(removeShortcut).toHaveCSS('background-color', background);
			await expect(removeShortcut).toHaveCSS('color', color);
		};
		await expectShortcutMenuIcons(false);
		await checkRemoveHighlight();
		await page.screenshot({ path: info.outputPath('sessions-shortcut-menu.png') });
		await page.keyboard.press('Escape');
		await expect(more).toBeFocused();
		await more.press('ArrowLeft');
		await expect(edit).toBeFocused();
		const searchSettings = navigation.getByRole('searchbox');
		for (const query of pickerQueries) {
			await searchSettings.fill(query);
			await expect(rows.filter({ hasText: modelPickerTitle }).locator('kbd')).toHaveCount(3);
		}
		await searchSettings.fill('@id:sessions.shortcuts.conversations.cancelDictation');
		const fixed = rows.filter({ hasText: chinese ? '取消当前聊天听写' : 'Cancel active chat dictation' });
		await expect(fixed).toHaveCSS('height', `${bounds.height}px`);
		await expect(fixed.locator('kbd')).toHaveCount(1);
		await expect(fixed.getByRole('button')).toHaveCount(0);
		await expect(edit).toHaveCount(0);
		await searchSettings.press('Escape');
		await parent.click();
		await expect(manage).toBeFocused();
		await expect(edit).toHaveCount(0);
		await manage.click();
		await expect(parent).toBeVisible();
		await shortcutRow.hover();
		await edit.click();
		const recording = page.getByRole('dialog', { name: chinese ? /编辑.*全局搜索/ : /Edit shortcut for .*Global Search/ });
		await expect(recording.getByRole('textbox')).toBeFocused();
		await page.keyboard.press('Shift+Alt+ArrowLeft');
		await expect(recording.locator('kbd').last()).toHaveText('←');
		await expect(recording.locator('.ash-keybinding-label')).toHaveAttribute('aria-label', /Left/);
		await page.keyboard.press('Escape');
		await page.keyboard.press('ControlOrMeta+n');
		await expect(recording.getByRole('alert')).toContainText(chinese ? '冲突' : 'conflict');
		await page.screenshot({ path: info.outputPath('sessions-shortcut-recording.png') });
		await expect(recording.getByRole('button', { name: chinese ? '保存' : 'Save', exact: true })).toBeEnabled();
		await page.keyboard.press('Escape');
		await expect(recording.getByRole('textbox')).toHaveValue('');
		await page.keyboard.press('Escape');
		await expect(edit).toBeFocused();
		await edit.press('Enter');
		await recording.getByRole('textbox').press('Control+Shift+9');
		await page.keyboard.press('Enter');
		const reset = settings.getByRole('button', { name: chinese ? /重置.*全局搜索/ : /Reset shortcut for .*Global Search/ });
		await expect(reset).toBeVisible();
		await expect(shortcutTools.getByRole('button')).toHaveCount(3);
		await expect(reset.locator('[data-ash-icon-id="discard"]')).toBeVisible();
		await expect(edit).toBeFocused();
		await category.hover();
		await category.focus();
		await expect(reset).toBeVisible();
		await expect(shortcutTools).toHaveCSS('opacity', '1');
		await expect(reset).toHaveCSS('opacity', '0.65');
		await expect(edit.locator('..')).toHaveCSS('opacity', '0');
		await expect(more.locator('..')).toHaveCSS('opacity', '0');
		await expect(shortcutRow.locator('.ash-settings-shortcut-modified')).toHaveCount(0);
		expect((await keycap.boundingBox())!.x).toBe(column);
		await page.screenshot({ path: info.outputPath('sessions-shortcut-modified.png') });
		await page.setViewportSize({ width: 660, height: viewport.height });
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await expect(reset).toBeVisible();
		await shortcutRow.scrollIntoViewIfNeeded();
		await expect.poll(divider).toBe('solid');
		await checkDividerWidth();
		await checkKeycaps();
		const localSearch = settings.getByRole('searchbox', { name: chinese ? '搜索 Agent 窗口快捷键' : 'Search Agent Window shortcuts' });
		const filter = settings.getByRole('button', { name: chinese ? '筛选快捷键' : 'Filter shortcuts' });
		const searchBox = (await localSearch.boundingBox())!;
		expect((await filter.boundingBox())!.x).toBeGreaterThan(searchBox.x + searchBox.width);
		const resetBox = (await reset.boundingBox())!;
		const pencil = (await edit.boundingBox())!;
		expect(Math.abs(resetBox.y + resetBox.height / 2 - pencil.y - pencil.height / 2)).toBeLessThan(1);
		expect((await keycap.boundingBox())!.y).toBeGreaterThan(pencil.y);
		expect(await rows.evaluateAll(elements => elements.every(row => row.scrollWidth <= row.clientWidth))).toBe(true);
		await page.screenshot({ path: info.outputPath('sessions-shortcut-narrow.png') });
		await more.press('Enter');
		await checkRemoveHighlight();
		await page.screenshot({ path: info.outputPath('sessions-shortcut-menu-dark.png') });
		await page.keyboard.press('Escape');
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		await page.setViewportSize(viewport);
		await searchSettings.fill(chinese ? '全局搜索' : 'Global Search');
		await expect(reset).toBeVisible();
		await searchSettings.press('Escape');
		await sessionsSettingsCloseButton(settings).click();
		await accounts.press('Control+Shift+9');
		await expect(sidebarSearch).toBeVisible();
		await page.keyboard.press('Escape');
		await accounts.click();
		await page.getByRole('menuitem', { name: chinese ? '设置' : 'Settings', exact: true }).click();
		await searchSettings.fill(shortcutsTitle);
		await manage.click();
		await expect(searchSettings).toHaveValue('');
		await shortcutRow.hover();
		await reset.click();
		await expect(reset).toHaveCount(0);
		await expect(edit).toBeFocused();

		await expect(filter.locator('[data-ash-icon-id="list-filter"]')).toBeVisible();
		// Narrowing and clearing the search should preserve controls and keycaps,
		// including rows temporarily filtered out of the list.
		const retained = await settings.evaluateHandle(element => Array.from(element.querySelectorAll('.ash-settings-shortcut-row kbd, .ash-settings-shortcut-row button')));
		await localSearch.fill('no-matching-shortcut-12345');
		await expect(rows).toHaveCount(0);
		await expect(heading).toHaveCSS('clip-path', 'none');
		const inputBox = settings.locator('.ash-settings-heading-search .ash-input-box');
		await expect(inputBox.getByRole('button')).toHaveCount(0);
		expect((await inputBox.boundingBox())!.width - (await localSearch.boundingBox())!.width).toBeLessThan(4);
		await localSearch.fill(chinese ? '全局' : 'Glob');
		await expect(edit).toBeVisible();
		await localSearch.fill(chinese ? '全局搜索' : 'Global Search');
		await expect(edit).toBeVisible();
		await expect(fixed).toHaveCount(0);
		await searchSettings.fill('@id:sessions.shortcuts.conversations.cancelDictation');
		await expect(fixed).toBeVisible();
		await searchSettings.press('Escape');
		await expect(fixed).toHaveCount(0);
		await localSearch.press('Escape');
		await expect(localSearch).toHaveValue('');
		await expect(fixed).toBeVisible();
		await expect(localSearch).toBeFocused();
		expect(await retained.evaluate(nodes => nodes.length > 0 && nodes.every(node => node.isConnected))).toBe(true);
		await retained.dispose();
		await edit.press('Shift+F10');
		await expect(page.getByRole('menuitem').first()).toBeVisible();
		await page.getByRole('menuitem', { name: chinese ? '添加快捷键' : 'Add Keybinding' }).click();
		await page.getByRole('dialog').getByRole('textbox').press('Control+Shift+8');
		await page.keyboard.press('Enter');
		await expect(edit).toHaveCount(2);
		await filter.click();
		const filterMenu = page.locator('.ash-menu-no-icons').filter({ hasText: chinese ? '已修改' : 'Modified' });
		const allFilters = filterMenu.getByRole('menuitemcheckbox').first();
		await expect(allFilters).toHaveAccessibleName(chinese ? '全部' : 'All');
		await expect(allFilters).toBeChecked();
		await expect(filterMenu.locator('.ash-menu-leading-slot')).toHaveCount(0);
		await filterMenu.getByText(chinese ? '已修改' : 'Modified', { exact: true }).click();
		await expect(edit).toHaveCount(1);
		await expect(filter).toHaveAttribute('aria-pressed', 'true');
		const token = inputBox.getByRole('button');
		await expect(token).toHaveText('@modified');
		await expect(token.locator('.ash-icon')).toHaveCount(0);
		expect((await token.boundingBox())!.x + (await token.boundingBox())!.width).toBeLessThanOrEqual((await localSearch.boundingBox())!.x);
		await expect(reset).toBeVisible();
		await shortcutRow.hover();
		await edit.click({ button: 'right' });
		await expectShortcutMenuIcons(true);
		await removeShortcut.click();
		await expect(edit).toHaveCount(0);
		await localSearch.press('Escape');
		await expect(filter).toHaveAttribute('aria-pressed', 'false');
		await edit.press('Shift+F10');
		await expect(page.getByRole('menuitem').first()).toBeVisible();
		await page.getByRole('menuitem', { name: chinese ? '移除' : 'Remove', exact: true }).click();
		await expect(edit).toHaveAccessibleName(chinese ? /未绑定/ : /Unassigned/);
		await shortcutRow.hover();
		await reset.click();
		await expect(reset).toHaveCount(0);
		await edit.press('Shift+F10');
		await page.getByRole('menuitem', { name: chinese ? '显示相同快捷键' : 'Show Same Keybindings' }).click();
		await expect(filter).toHaveAttribute('aria-pressed', 'true');
		await expect(fixed).toHaveCount(0);
		await more.click();
		await page.getByRole('menuitem', { name: chinese ? '显示详情' : 'Show Details', exact: true }).click();
		await expect(shortcutRow).toContainText('isSessionsWindow');
		await page.screenshot({ path: info.outputPath('sessions-shortcut-matches.png') });
		await more.click();
		await page.getByRole('menuitem', { name: chinese ? '隐藏详情' : 'Hide Details', exact: true }).click();
		await expect(shortcutRow).not.toContainText('isSessionsWindow');
		const query = chinese ? '全局搜索' : 'Global Search';
		await localSearch.fill(query);
		await filter.click();
		await expect(allFilters).not.toBeChecked();
		await allFilters.click();
		await expect(filter).toHaveAttribute('aria-pressed', 'false');
		await expect(localSearch).toHaveValue(query);
		await expect(token).toHaveCount(0);
		await localSearch.fill(query + ' @');
		await expect(allFilters).toBeVisible();
		await expect(localSearch).toBeFocused();
		await filterMenu.getByText(chinese ? '已修改' : 'Modified', { exact: true }).click();
		await expect(token).toHaveText('@modified');
		await expect(localSearch).toHaveValue(query);
		await expect(localSearch).toBeFocused();
		await localSearch.fill('@');
		await expect(allFilters).toBeVisible();
		await localSearch.press('Escape');
		await expect(filterMenu).toHaveCount(0);
		await expect(localSearch).toHaveValue('');
		await expect(token).toHaveText('@modified');
		await localSearch.fill('@');
		await localSearch.press('ArrowUp');
		await page.keyboard.press('Enter');
		await expect(token).toHaveText('@unassigned');
		await expect(localSearch).toBeFocused();
		await localSearch.fill('@conflicts ' + query);
		await expect(token).toHaveText('@conflicts');
		await expect(localSearch).toHaveValue(query);
		await filter.click();
		await expect(filterMenu.getByRole('menuitemcheckbox').nth(2)).toBeChecked();
		await filterMenu.getByRole('menuitemcheckbox').last().click();
		await expect(token).toHaveText('@unassigned');
		await page.setViewportSize({ width: 660, height: viewport.height });
		expect((await localSearch.boundingBox())!.width).toBeGreaterThan((await inputBox.boundingBox())!.width * 0.4);
		await expect(inputBox).toHaveJSProperty('scrollWidth', await inputBox.evaluate(box => box.clientWidth));
		await token.click();
		await page.setViewportSize(viewport);
		await expect(localSearch).toBeFocused();
		await expect(localSearch).toHaveValue(query);
		await localSearch.fill('');
		await localSearch.pressSequentially('@modified');
		await expect(token).toHaveText('@modified');
		await localSearch.press('Backspace');
		await expect(token).toHaveCount(0);
		await expect(fixed).toBeVisible();
	});

	test('Avatar gallery pans in both axes without changing the draft until selection', async () => {
		const { page, info } = browserTests;
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.goto('/sessions.html?profileUsage&catalog&locale=en');
		await page.locator('[data-action-id="sessions.activity.accounts"] button').click();
		await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
		const settings = page.getByRole('region', { name: 'Settings', exact: true });
		const photo = settings.getByRole('button', { name: 'Change avatar' });
		await expect(photo).toHaveAttribute('aria-haspopup', 'menu');
		await photo.click();
		const menu = page.getByRole('menu');
		await expect(menu.getByRole('menuitem')).toHaveText(['Upload photo', 'Choose an avatar']);
		await expect(menu.locator('.ash-menu-action-icon')).toHaveCount(2);
		await expect(photo.locator('.ash-icon-edit')).toBeVisible();
		const anchor = (await photo.boundingBox())!;
		const popup = (await menu.boundingBox())!;
		expect(popup.y).toBeGreaterThan(anchor.y + anchor.height);
		expect(Math.abs(popup.x + popup.width - anchor.x - anchor.width)).toBeLessThanOrEqual(2);
		await page.screenshot({ path: info.outputPath('avatar-menu.png') });
		await menu.getByRole('menuitem', { name: 'Choose an avatar' }).click();
		const dialog = page.getByRole('dialog', { name: 'Choose an avatar' });
		await expect(dialog).toBeVisible();
		expect(await dialog.evaluate(element => element.matches(':modal'))).toBe(true);
		await expect(dialog.getByRole('button', { name: /Choose image|Use default/ })).toHaveCount(0);
		const shuffle = dialog.getByRole('button', { name: 'Shuffle' });
		await expect(shuffle.locator('.ash-icon-shuffle')).toBeVisible();
		const shuffleBox = (await shuffle.boundingBox())!;
		const cancelBox = (await dialog.getByRole('button', { name: 'Cancel' }).boundingBox())!;
		expect(shuffleBox.y).toBe(cancelBox.y);
		expect(shuffleBox.x).toBe((await dialog.locator('.ash-avatar-preview').boundingBox())!.x);
		const gallery = dialog.getByRole('listbox');
		const stage = gallery.locator('.ash-avatar-stage');
		const preview = dialog.locator('.ash-sessions-avatar [data-avatar]');
		const options = gallery.getByRole('option');
		const initial = gallery.getByRole('option', { selected: true });
		await expect(initial).toHaveCSS('filter', 'none');
		await expect(stage).toHaveCSS('mask-image', /radial-gradient/);
		expect(await options.evaluateAll(items => items.some(item => getComputedStyle(item).filter.startsWith('blur(')))).toBe(true);
		const neighbor = gallery.getByRole('option', { name: 'Comet, Orange' });
		const before = await neighbor.boundingBox();
		await dialog.getByRole('button', { name: 'Mint' }).click();
		await expect(preview).toHaveAttribute('data-avatar', 'ink:stairs:mint');
		expect(await neighbor.boundingBox()).toEqual(before);
		const bounds = (await gallery.boundingBox())!;
		const x = bounds.x + bounds.width / 2;
		const y = bounds.y + bounds.height / 2;
		await page.mouse.move(x, y);
		const center = () => gallery.evaluate(element => {
			const box = element.getBoundingClientRect();
			return element.ownerDocument.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest<HTMLElement>('[data-avatar]')?.dataset.avatar;
		});
		const layoutSnapshot = () => gallery.evaluate(element => [...element.querySelectorAll<HTMLElement>('[role=option]')]
			.map(item => `${item.dataset.avatar}:${item.style.transform}`).join('|'));
		const waitSettled = async () => {
			let previous = await layoutSnapshot();
			await expect.poll(async () => {
				const current = await layoutSnapshot();
				const settled = current === previous;
				previous = current;
				return settled;
			}).toBe(true);
		};
		for (const [dx, dy] of [[0, 78], [31, 0], [0, -78], [-31, 0]]) {
			const previous = await center();
			await page.mouse.wheel(bounds.width / 8.6 * dx, bounds.height / 5 * 0.88 * dy);
			await expect.poll(center).not.toBe(previous);
			expect(await options.count()).toBeLessThan(60);
		}
		await expect.poll(center).toBe('ink:stairs:mint');
		await waitSettled();
		await page.mouse.down();
		await page.mouse.move(x + 28, y, { steps: 4 });
		await dialog.screenshot({ path: info.outputPath('avatar-drag.png') });
		await page.mouse.move(x + 138, y, { steps: 8 });
		await page.mouse.up();
		// Flicking continues smoothly with inertia after pointer release and settles without changing the draft.
		const afterReleaseSnapshot = await layoutSnapshot();
		await expect.poll(layoutSnapshot).not.toBe(afterReleaseSnapshot);
		await waitSettled();
		await expect.poll(center).not.toBe('ink:stairs:mint');
		await expect(preview).toHaveAttribute('data-avatar', 'ink:stairs:mint');
		const next = await center();
		await page.mouse.click(x, y);
		await expect(preview).toHaveAttribute('data-avatar', next!);
		await waitSettled();
		// Reduced motion stops immediately on release without inertial coasting.
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x - 110, y, { steps: 6 });
		await page.mouse.up();
		await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
		const reducedAfterRelease = await layoutSnapshot();
		await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
		expect(await layoutSnapshot()).toBe(reducedAfterRelease);
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await shuffle.click();
		await expect(preview).not.toHaveAttribute('data-avatar', next!);
		await shuffle.click({ clickCount: 3 });
		expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await dialog.getByRole('button', { name: 'Paper Cuts' }).click();
		await expect(initial.locator('span')).toHaveCSS('background-color', 'rgb(255, 244, 227)');
		await dialog.getByRole('button', { name: 'Apricot' }).click();
		await expect(initial.locator('span')).toHaveCSS('background-color', 'rgb(27, 25, 28)');
		await dialog.screenshot({ path: info.outputPath('avatar-dark.png') });
		await page.setViewportSize({ width: 400, height: 490 });
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		await expect(stage).toHaveCSS('mask-image', 'none');
		await expect(shuffle).toBeInViewport({ ratio: 1 });
		await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeInViewport();
		expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
		await dialog.screenshot({ path: info.outputPath('avatar-narrow.png') });
		await dialog.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(photo.locator('[data-avatar]')).toHaveAttribute('data-avatar', 'paper:rain:apricot');
		await photo.click();
		await menu.getByRole('menuitem', { name: 'Choose an avatar' }).click();
		await dialog.getByRole('button', { name: 'Emoji' }).click();
		await shuffle.click();
		const chosen = dialog.locator('.ash-sessions-avatar');
		await expect(chosen).not.toHaveAttribute('data-portrait', '🦉');
		const portrait = await chosen.getAttribute('data-portrait');
		await dialog.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(photo.locator('.ash-sessions-avatar')).toHaveAttribute('data-portrait', portrait!);
		await photo.click();
		await menu.getByRole('menuitem', { name: 'Choose an avatar' }).click();
		await expect(dialog.getByRole('button', { pressed: true }).filter({ hasText: portrait! })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(photo).toBeFocused();
		await photo.click();
		await menu.getByRole('menuitem', { name: 'Choose an avatar' }).click();
		await expect(dialog).toBeVisible();
		await page.mouse.click(5, 5);
		await expect(dialog).toBeHidden();
		await expect(photo).toBeFocused();
	});

	test('Profile details update the sidebar and new chat greeting independently', async function () {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?profileUsage&catalog&locale=zh-CN');
		const account = page.locator('[data-action-id="sessions.activity.accounts"] button');
		const settings = page.getByRole('region', { name: '设置', exact: true });
		const navigation = sessionsSettingsNavigation(settings);
		const openProfile = async () => {
			await account.click();
			await page.getByRole('menuitem', { name: '设置', exact: true }).click();
			await expect(navigation.getByRole('button', { name: '个人资料', exact: true })).toHaveAttribute('aria-current', 'page');
		};
		const back = sessionsSettingsCloseButton(settings);
		const heading = page.locator('.ash-sessions-native-chat-welcome-heading:visible');
		const fullName = settings.getByRole('textbox', { name: '姓名', exact: true });
		const preferredName = settings.getByRole('textbox', { name: '称呼', exact: true });
		const greet = settings.getByRole('switch', { name: '在欢迎语中显示称呼' });
		const photo = settings.getByRole('button', { name: '更换头像' });
		const dialog = page.getByRole('dialog', { name: '选择头像', exact: true });
		const upload = page.getByRole('menuitem', { name: '上传照片' });
		const choose = page.getByRole('menuitem', { name: '选择头像' });
		await openProfile();
		await expect(settings.getByText('称呼会随每条消息发送给模型。留空时，仅欢迎语使用姓名。')).toBeVisible();
		await expect(preferredName).toHaveAttribute('placeholder', '选填');
		await expect(greet).toBeChecked();
		const positions = await Promise.all([photo, fullName, preferredName, greet, settings.locator('.ash-profile-usage')].map(async control => (await control.boundingBox())!.y));
		expect(positions).toEqual([...positions].sort((a, b) => a - b));
		await fullName.fill('林青');
		await fullName.press('Tab');
		await expect(photo).toHaveText('林');
		await expect(preferredName).toBeFocused();
		await back.click();
		await expect(heading).toHaveText('林青，今天想做些什么？');
		await expect(account).toHaveAccessibleName('林青，账户');
		await expect(account.locator('.ash-sessions-avatar')).toHaveText('林');
		await openProfile();
		await preferredName.fill('小林');
		await preferredName.press('Tab');
		await expect(greet).toBeFocused();
		await page.screenshot({ path: info.outputPath('sessions-profile-details.png') });
		await photo.click();
		await expect(choose).toBeVisible();
		await page.screenshot({ path: info.outputPath('avatar-menu-zh.png') });
		await page.keyboard.press('Escape');
		await expect(photo).toBeFocused();
		await photo.press('Enter');
		await expect(upload).toBeFocused();
		await page.keyboard.press('ArrowDown');
		await expect(choose).toBeFocused();
		await page.keyboard.press('Enter');
		const gallery = dialog.getByRole('listbox');
		const save = dialog.getByRole('button', { name: '保存', exact: true });
		await expect(gallery).toBeFocused();
		await expect(gallery.getByRole('option', { selected: true })).toHaveAccessibleName('楼梯，长春花蓝');
		await dialog.screenshot({ path: info.outputPath('avatar-ink.png') });
		await gallery.press('ArrowRight');
		await expect(gallery.getByRole('option', { selected: true })).toHaveAccessibleName('流火，橘橙');
		await dialog.getByRole('button', { name: '薄荷绿' }).click();
		await expect(gallery.getByRole('option', { selected: true })).toHaveAccessibleName('流火，薄荷绿');
		await save.click();
		await expect(photo).toBeFocused();
		await expect(photo.locator('[data-avatar]')).toHaveAttribute('data-avatar', 'ink:comet:mint');
		await back.click();
		await expect(account.locator('[data-avatar]')).toHaveAttribute('data-avatar', 'ink:comet:mint');
		await expect(heading).toHaveText('小林，今天想做些什么？');
		await openProfile();
		await expect(fullName).toHaveValue('林青');
		await expect(preferredName).toHaveValue('小林');
		await greet.press('Space');
		await expect(greet).not.toBeChecked();
		const png = await photo.screenshot();
		await photo.click();
		await choose.click();
		await expect(gallery.getByRole('option', { selected: true })).toHaveAccessibleName('流火，薄荷绿');
		await dialog.getByRole('button', { name: '纸刻' }).click();
		await dialog.screenshot({ path: info.outputPath('avatar-paper.png') });
		await expect(gallery.getByRole('option', { selected: true })).toHaveAccessibleName('雨滴，钴蓝');
		await dialog.getByRole('button', { name: '取消', exact: true }).click();
		await expect(photo.locator('[data-avatar]')).toHaveAttribute('data-avatar', 'ink:comet:mint');
		const uploadPhoto = async (buffer: Buffer) => {
			await photo.click();
			const picker = page.waitForEvent('filechooser');
			await upload.click();
			await (await picker).setFiles({ name: 'portrait.png', mimeType: 'image/png', buffer });
		};
		await uploadPhoto(Buffer.from('invalid'));
		await expect(settings.getByRole('alert')).toContainText('PNG');
		await expect(photo.locator('[data-avatar]')).toHaveAttribute('data-avatar', 'ink:comet:mint');
		await uploadPhoto(png);
		await expect(photo.locator('img')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
		await expect(settings.getByRole('alert')).toHaveCount(0);
		await expect(dialog).toHaveCount(0);
		await photo.click();
		await choose.click();
		await expect(gallery.getByRole('option', { selected: true })).toHaveAccessibleName('楼梯，长春花蓝');
		await page.keyboard.press('Escape');
		await expect(photo).toBeFocused();
		await expect(photo.locator('img')).toBeVisible();
		await photo.click();
		await page.getByRole('menuitem', { name: '恢复默认头像' }).click();
		await expect(photo).toHaveText('林');
		await back.click();
		await expect(heading).toHaveText('今天想做些什么？');
		await openProfile();
		await expect(greet).not.toBeChecked();
		await expect(preferredName).toHaveValue('小林');
		await settings.locator('[data-settings-item-id="sessions.profile.greetByName"] .ash-switch-track').click();
		await expect(greet).toBeChecked();
		const search = navigation.getByRole('searchbox', { name: '搜索设置' });
		await search.fill('@id:profile.avatar');
		await expect(photo).toBeVisible();
		await expect(fullName).toHaveCount(0);
		await search.fill('@modified @id:sessions.chat.experimental.welcomeName');
		await expect(preferredName).toHaveValue('小林');
		await expect(photo).toHaveCount(0);
		await search.fill('');
		await page.setViewportSize({ width: 620, height: 720 });
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		await expect(fullName).toBeVisible();
		await expect(preferredName).toBeVisible();
		expect(await fullName.evaluate(input => input.getBoundingClientRect().right <= document.documentElement.clientWidth)).toBe(true);
		await page.screenshot({ path: info.outputPath('sessions-profile-narrow.png') });
		await back.click();
		await expect(heading).toHaveText('小林，今天想做些什么？');
	});

	test('Profile token activity shows measured days, switches periods, and fits a narrow window', async function () {
		const { page, info } = browserTests;
		const sunday = await page.evaluate(() => new Date(2026, 11, 13, 23, 59).getTime());
		await page.clock.install({ time: sunday });
		await page.goto('/sessions.html?profileUsage&locale=zh-CN');
		await page.getByRole('button', { name: '账户', exact: true }).click();
		await page.getByRole('menuitem', { name: '设置', exact: true }).click();
		const settings = page.getByRole('region', { name: '设置', exact: true });
		const chart = settings.getByRole('slider', { name: 'Token 活动' });
		await expect(settings.locator('.ash-profile-scope')).toHaveText('统计当前服务器的用量，归档或删除会话后仍保留记录。');
		await expect(settings.getByText('最近 365 天', { exact: true })).toBeVisible();
		await expect(chart.locator('.ash-profile-cell')).toHaveCount(365);
		await expect(chart).toHaveAttribute('aria-valuetext', /12月13日/);
		await expect(chart.locator('.ash-profile-cell').first()).toHaveCSS('grid-row-start', '7');
		await page.clock.fastForward(61_000);
		await expect(chart).toHaveAttribute('aria-valuetext', /12月14日/);
		await expect(chart.locator('.ash-profile-cell').first()).toHaveCSS('grid-row-start', '1');
		await settings.locator('.ash-profile-activity').screenshot({ path: info.outputPath('sessions-profile-rolling.png'), scale: 'css' });
		await chart.press('Home');
		await expect(chart).toHaveAttribute('aria-valuetext', /未报告 Token 用量.*2 次模型调用/);
		await expect(chart.locator('.ash-profile-cell').first()).toHaveCSS('background-image', /repeating-linear-gradient/);
		await expect(chart.locator('.ash-profile-cell').nth(5)).toHaveCSS('background-image', 'none');
		const reads = () => page.evaluate(() => window.ashSessionsIntegration.getUsageReads());
		const previousReads = await reads();
		const calls = settings.locator('.ash-profile-summary dd').nth(1);
		const previousCalls = Number((await calls.innerText()).replaceAll(',', ''));
		const purposes = settings.getByRole('table', { name: '按用途统计' });
		await expect(purposes.getByRole('columnheader')).toHaveText(['用途', '模型调用次数', 'Token 总量', 'Token 占比']);
		await expect(purposes.getByRole('rowheader')).toHaveText(['主对话', '活动标题', '会话标题', '会话回顾']);
		await expect(purposes.locator('tbody td:last-child')).toHaveText([/%/, /%/, /%/, /%/]);
		await expect(settings.getByText('占比仅按已报告的 Token 计算。', { exact: true })).toBeVisible();
		const purposeCalls = () => purposes.locator('tbody td:first-of-type').evaluateAll(cells =>
			cells.reduce((sum, cell) => sum + Number(cell.textContent?.replaceAll(',', '')), 0));
		expect(await purposeCalls()).toBe(previousCalls);
		await settings.locator('.ash-profile-purposes').screenshot({ path: info.outputPath('sessions-profile-purposes.png'), scale: 'css' });
		const models = settings.getByRole('table', { name: '按模型统计' });
		const rows = models.locator('tbody tr');
		await expect(rows).toHaveCount(3);
		await expect(rows.locator('th')).toHaveText([/gpt-5.6.*openai/, /claude-sonnet-4-6.*anthropic/, '未知模型']);
		await expect(rows.last().locator('td')).toHaveText(['2', '未报告', '未报告', '未报告']);
		const modelCalls = () => rows.locator('td:first-of-type').evaluateAll(cells =>
			cells.reduce((sum, cell) => sum + Number(cell.textContent?.replaceAll(',', '')), 0));
		expect(await modelCalls()).toBe(previousCalls);
		await settings.locator('.ash-profile-models').screenshot({ path: info.outputPath('sessions-profile-models.png'), scale: 'css' });
		await page.evaluate(() => window.ashSessionsIntegration.recordModelUsage());
		await expect(calls).toHaveText((previousCalls + 1).toLocaleString('zh-CN'));
		expect(await reads()).toEqual([...previousReads, 2]);
		expect(await modelCalls()).toBe(previousCalls + 1);
		expect(await purposeCalls()).toBe(previousCalls + 1);
		await expect(chart).toBeFocused();
		await expect(chart).toHaveAttribute('aria-valuenow', '1');
		await page.evaluate(() => window.dispatchEvent(new Event('focus')));
		await expect.poll(reads).toEqual([...previousReads, 2, 365]);
		const months = settings.locator('.ash-profile-months');
		const visibleMonths = () => months.evaluate(row => {
			const rect = row.getBoundingClientRect();
			let right = rect.left;
			let count = 0;
			for (const label of row.children) {
				if (getComputedStyle(label).visibility === 'hidden') continue;
				const bounds = label.getBoundingClientRect();
				if (bounds.left < right || bounds.right > rect.right + 1) return -1;
				right = bounds.right;
				count++;
			}
			return count;
		});
		await expect(months.getByText('1月', { exact: true })).toBeVisible();
		const wideCount = await visibleMonths();
		expect(wideCount).toBeGreaterThan(9);
		await settings.getByRole('button', { name: '上一年', exact: true }).click();
		await expect(chart).toHaveAttribute('aria-valuemax', /36[56]/);
		await expect(rows).toHaveCount(2);
		const totalTokens = Number((await settings.locator('.ash-profile-summary dd').first().innerText()).replaceAll(',', ''));
		const purposeTokens = await purposes.locator('tbody td:nth-of-type(2)').evaluateAll(cells =>
			cells.reduce((sum, cell) => sum + Number(cell.textContent?.replaceAll(',', '')), 0));
		expect(purposeTokens).toBe(totalTokens);
		await page.setViewportSize({ width: 1280, height: 1440 });
		await settings.locator('.ash-profile-usage').screenshot({ path: info.outputPath('sessions-profile-usage.png'), scale: 'css' });
		await page.setViewportSize({ width: 1280, height: 720 });
		const cells = chart.locator('.ash-profile-cell');
		const color = (index: number) => cells.nth(index).evaluate(element => getComputedStyle(element).backgroundColor);
		for (const theme of ['ash-dark', 'ash-high-contrast-dark', 'ash-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			expect(await color(1)).not.toBe(await color(0));
		}
		await cells.nth(1).hover();
		await expect(chart).toHaveAttribute('aria-valuetext', /1月2日.*15,400 Token.*14 次模型调用/);
		await chart.press('Home');
		await chart.press('ArrowDown');
		await expect(chart).toHaveAttribute('aria-valuenow', '2');
		await settings.getByRole('button', { name: '每周', exact: true }).click();
		await expect(chart).toHaveAttribute('aria-valuemax', /5[34]/);
		await settings.locator('.ash-profile-activity').screenshot({ path: info.outputPath('sessions-profile-weekly.png'), scale: 'css' });
		await chart.locator('.ash-profile-week').nth(2).hover({ position: { x: 2, y: 2 } });
		await expect(chart).toHaveAttribute('aria-valuenow', '3');
		await settings.getByRole('button', { name: '累计总量', exact: true }).click();
		await settings.locator('.ash-profile-activity').screenshot({ path: info.outputPath('sessions-profile-cumulative.png'), scale: 'css' });
		await chart.press('Home');
		await chart.press('ArrowRight');
		await chart.press('ArrowRight');
		await expect(chart).toHaveAttribute('aria-valuetext', /27,500 Token.*25 次模型调用/);
		await page.setViewportSize({ width: 420, height: 700 });
		await settings.getByRole('button', { name: '每天', exact: true }).click();
		await expect(chart).toBeVisible();
		expect(await chart.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
		await settings.getByRole('button', { name: '下一年', exact: true }).click();
		await expect(chart).toHaveAttribute('aria-valuetext', /12月14日/);
		await expect(chart.locator('.ash-profile-cell')).toHaveCount(365);
		await expect.poll(visibleMonths).toBeGreaterThan(1);
		expect(await visibleMonths()).toBeLessThan(wideCount);
		await expect(rows).toHaveCount(3);
		await expect(models.getByRole('columnheader')).toHaveCount(3);
		expect(await purposes.evaluate(table => table.getBoundingClientRect().width <= table.parentElement!.clientWidth + 1)).toBe(true);
		await settings.locator('.ash-profile-purposes').screenshot({ path: info.outputPath('sessions-profile-purposes-narrow.png'), scale: 'css' });
		expect(await models.evaluate(table => table.getBoundingClientRect().width <= table.parentElement!.clientWidth + 1)).toBe(true);
		await settings.locator('.ash-profile-models').screenshot({ path: info.outputPath('sessions-profile-models-narrow.png'), scale: 'css' });
		await page.setViewportSize({ width: 1280, height: 720 });
		await expect.poll(visibleMonths).toBe(wideCount);
		const previousYear = settings.getByRole('button', { name: '上一年', exact: true });
		await previousYear.click();
		await expect(rows).toHaveCount(2);
		await previousYear.click();
		await expect(settings.locator('.ash-profile-models')).toContainText('这段时间没有模型调用记录。');
		await expect(models).toHaveCount(0);
		await expect(purposes).toHaveCount(0);
	});

	test('notification settings expose scheduled task preferences in Chinese', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?locale=zh-CN');
		await page.getByRole('button', { name: '账户', exact: true }).click();
		await page.getByRole('menuitem', { name: '设置', exact: true }).click();
		const settings = page.getByRole('region', { name: '设置', exact: true });
		const navigation = sessionsSettingsNavigation(settings);
		const notifications = navigation.getByRole('group', { name: '基础' }).getByRole('button', { name: '通知', exact: true });
		await notifications.click();
		await expect(notifications.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'bell');
		await expect(settings.getByRole('heading', { name: '通知', exact: true, level: 1 })).toBeVisible();
		const notifyOnSuccess = settings.getByRole('switch', { name: '运行成功时通知', exact: true });
		await expect(settings.getByText('定时任务', { exact: true })).toBeVisible();
		const notifyOnFailure = settings.getByRole('switch', { name: '运行失败时通知', exact: true });
		await expect(notifyOnFailure).toBeChecked();
		await notifyOnFailure.press('Space');
		await expect(notifyOnFailure).not.toBeChecked();
		await expect(notifyOnSuccess).not.toBeChecked();
		await notifyOnSuccess.press('Space');
		await expect(notifyOnSuccess).toBeChecked();
		await expect(settings.locator('[data-configuration-key="chat.notifyWindowOnConfirmation"]')).toHaveCount(0);
		await expect(settings.locator('[data-configuration-key="chat.notifyWindowOnResponseReceived"]')).toHaveCount(0);
		await expect(settings.locator('[data-configuration-key="sessions.showApplicationBadge"]')).toHaveCount(0);

		await navigation.getByRole('button', { name: '桌面应用', exact: true }).click();
		await expect(notifyOnSuccess).toHaveCount(0);
		await notifications.click();
		await expect(notifyOnFailure).not.toBeChecked();
		await expect(notifyOnSuccess).toBeChecked();
		await navigation.getByRole('searchbox', { name: '搜索设置' }).fill('@id:sessions.automations.notifyOnSuccess');
		await expect(notifyOnSuccess).toBeChecked();
		await navigation.getByRole('searchbox', { name: '搜索设置' }).fill('@id:sessions.automations.notifyOnFailure');
		await expect(notifyOnFailure).not.toBeChecked();
	});

	test('language changes in place keep the Chat draft and update sidebar actions', async () => {
		const { page } = browserTests;
		const input = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor');
		await input.getByRole('textbox').focus();
		await page.keyboard.insertText('Keep this unsent draft');
		await page.getByRole('button', { name: 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
		await sessionsSettingsNavigation(page.locator('.ash-sessions-settings')).getByRole('button', { name: 'Desktop app', exact: true }).click();
		await page.getByRole('combobox', { name: 'Interface language', exact: true }).click();
		await page.getByRole('option', { name: '简体中文', exact: true }).click();
		await sessionsSettingsCloseButton(page.getByRole('region', { name: '设置', exact: true })).click();
		await expect(input).toContainText('Keep this unsent draft');
		await expect(page.locator('.ash-sessions-titlebar-conversation-title')).toHaveText('新聊天');
		await expect(page.locator('.ash-window-mode-control')).toHaveAccessibleName('聊天与代码');
		await expect(page.locator('[data-action-id="sessions.newSession"] button')).toHaveAccessibleName('新建聊天');
		await expect(page.locator('.ash-sessions-native-chat-welcome-heading:visible')).toHaveText('今天想做些什么？');
	});

	test('Settings opens with interruptible motion and honors the system motion preference', async () => {
		const { page } = browserTests;
		const accounts = page.getByRole('button', { name: 'Accounts', exact: true });
		const dialog = page.locator('dialog.ash-modal-editor');
		const profile = dialog.getByRole('heading', { name: 'Profile', level: 1, exact: true });
		await accounts.focus();
		for (const reducedMotion of ['no-preference', 'reduce'] as const) {
			await page.emulateMedia({ reducedMotion });
			const reduced = reducedMotion === 'reduce';
			await expect(page.locator('.ash-sessions-window')).toHaveClass(reduced ? /ash-reduce-motion/ : /ash-enable-motion/);
			// Capture the first style change even when a slow test driver would miss the transition.
			const opening = await dialog.evaluateHandle(element => {
				const state = { firstFocus: null as EventTarget | null };
				element.addEventListener('focusin', event => { state.firstFocus = event.target; }, { once: true });
				const observer = new MutationObserver(() => {
					if (!element.hasAttribute('open')) return;
					observer.disconnect();
					for (const animation of element.getAnimations({ subtree: true })) {
						const effect = animation.effect as KeyframeEffect;
						if (effect.target !== element) continue;
						animation.pause();
						animation.currentTime = Number(effect.getTiming().duration) / 2;
					}
				});
				observer.observe(element, { attributes: true, attributeFilter: ['open'] });
				return state;
			});
			await page.keyboard.press('ControlOrMeta+,');
			await expect(profile).toBeFocused();
			expect(await profile.evaluate((element, state) => element === state.firstFocus, opening)).toBe(true);
			await opening.dispose();
			const state = await dialog.evaluate(element => ({
				opacity: Number(getComputedStyle(element).opacity),
				backdrop: Number(getComputedStyle(element, '::backdrop').opacity),
				transform: getComputedStyle(element).transform,
			}));
			if (reduced) {
				expect(state).toEqual({ opacity: 1, backdrop: 1, transform: 'none' });
			} else {
				for (const opacity of [state.opacity, state.backdrop]) {
					expect(opacity).toBeGreaterThan(0);
					expect(opacity).toBeLessThan(1);
				}
				expect(state.transform).not.toBe('none');
			}
			await page.keyboard.press('Escape');
			await expect(dialog).toBeHidden();
			await expect(accounts).toBeFocused();
		}
	});

	suite('Sessions settings components', () => {
		setup(async function () {
			const { page } = browserTests;

			const accounts = page.getByRole('button', { name: 'Accounts', exact: true });
			await expect(accounts.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'account');
			await accounts.click();
			await expect(accounts).toHaveAttribute('aria-expanded', 'true');
			await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
		});

		test('foreground picker changes primary text and resets only foreground', async function () {
			const { page } = browserTests;
			const settings = page.locator('.ash-sessions-settings');
			await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.colorCustomizations', { 'description.foreground': '#345678' }));
			await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Appearance', exact: true }).click();
			const row = settings.locator('[data-settings-item-id="workbench.colorCustomizations"]');
			const button = row.getByRole('button', { name: 'Foreground color', exact: true });
			const picker = row.locator('.ash-color-picker-input');
			await expect(picker).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
			await expect(picker).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(picker.locator('.ash-color-picker-input-value')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			for (const key of ['sessions.backgroundColor', 'sessions.interfaceFontFamily']) {
				await expect(settings.locator(`[data-settings-item-id="${key}"]`).getByRole('combobox')).toHaveCSS('border-radius', '8px');
			}
			await expect(settings.locator('input[data-configuration-key="chat.fontFamily"]')).toHaveCSS('border-radius', '8px');
			const background = settings.locator('[data-settings-item-id="sessions.backgroundColor"]').getByRole('combobox');
			await background.hover();
			const hoverColor = await background.evaluate(element => getComputedStyle(element).backgroundColor);
			expect(hoverColor).not.toBe('rgba(0, 0, 0, 0)');
			const reference = (await background.boundingBox())!;
			const bounds = (await picker.boundingBox())!;
			expect(Math.abs(bounds.x + bounds.width - reference.x - reference.width)).toBeLessThan(1);
			await expect(row.getByRole('textbox')).toHaveCSS('text-align', 'end');
			const fields = picker.locator('.ash-color-picker-input-fields');
			await button.hover();
			await expect(button).toHaveCSS('background-color', hoverColor);
			await expect(picker).toHaveCSS('border-radius', '8px');
			await expect(button).toHaveCSS('border-radius', '6px');
			await expect(button.locator('.ash-color-picker-input-preview')).toHaveCSS('border-radius', '4px');
			await expect(button).toHaveCSS('width', '24px');
			await expect(button).toHaveCSS('height', '24px');
			await expect(picker).toHaveCSS('background-color', hoverColor);
			await expect(fields).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await fields.hover();
			await expect(picker).toHaveCSS('background-color', hoverColor);
			await expect(fields).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await button.focus();
			await expect(picker).not.toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
			await expect(row.getByRole('spinbutton')).toHaveCount(0);
			await button.click();
			await expect(page.getByRole('slider', { name: 'Opacity', exact: true })).toBeVisible();
			await expect(button).toHaveAttribute('aria-expanded', 'true');
			const panel = page.locator('.ash-color-picker.dialog');
			const toolbar = panel.getByRole('toolbar');
			const reset = toolbar.getByRole('button', { name: 'Reset Setting', exact: true });
			const close = toolbar.getByRole('button', { name: 'Close', exact: true });
			await expect(reset).toBeDisabled();
			await expect(reset.locator('[data-ash-icon-id="discard"]')).toBeVisible();
			await expect(close.locator('[data-ash-icon-id="close"]')).toBeVisible();
			await close.click();
			await expect(button).toHaveAttribute('aria-expanded', 'false');
			await expect(row.locator('.is-configured')).toHaveCount(0);
			const hex = row.getByRole('textbox');
			const initial = await hex.inputValue();
			await hex.click();
			await expect(hex).toBeFocused();
			await expect(picker).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(picker).not.toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
			await hex.fill('123456');
			await hex.press('Enter');
			const title = row.locator('.ash-configuration-setting-title');
			await expect(page.locator('.ash-workbench')).toHaveCSS('--ash-foreground', '#123456');
			await sessionsSettingsNavigation(settings).getByRole('searchbox').fill('@id:workbench.colorCustomizations');
			await expect(button).toHaveCount(1);
			await button.click();
			const opacity = page.getByRole('spinbutton', { name: 'Opacity (%)' });
			await opacity.fill('60');
			await opacity.press('Tab');
			await title.click();
			await expect(row.locator('.ash-color-picker-input-preview')).toHaveCSS('--ash-color-picker-value', '#12345699');
			await button.click();
			await expect(reset).toBeEnabled();
			const resetBounds = (await reset.boundingBox())!;
			const closeBounds = (await close.boundingBox())!;
			expect(resetBounds.width).toBe(resetBounds.height);
			expect(closeBounds.width).toBe(resetBounds.width);
			expect(closeBounds.height).toBe(resetBounds.height);
			expect(resetBounds.x + resetBounds.width).toBeLessThanOrEqual(closeBounds.x);
			await panel.screenshot({ path: browserTests.info.outputPath('foreground-color-picker.png') });
			await reset.click();
			await expect(reset).toBeDisabled();
			await expect(hex).toHaveValue(initial);
			await close.click();
			await expect(button).toBeFocused();
			await hex.fill('123456');
			await hex.press('Enter');
			await expect(page.locator('.ash-workbench')).toHaveCSS('--ash-foreground', '#123456');
			await title.click({ button: 'right' });
			await page.getByRole('menuitem', { name: 'Reset Setting', exact: true }).click();
			await expect(hex).toHaveValue(initial);
			await sessionsSettingsNavigation(settings).getByRole('searchbox').fill('@modified');
			await expect(button).toHaveCount(0);
			await expect(page.locator('.ash-workbench')).toHaveCSS('--ash-description-foreground', '#345678');
		});

		test('settings text fields share a fill and keep focus visible as instructions grow', async function () {
			const { page } = browserTests;
			const settings = page.locator('.ash-sessions-settings');
			const navigation = sessionsSettingsNavigation(settings);
			const instructions = page.getByRole('textbox', { name: 'Commit instructions' });
			const field = settings.locator('.ash-input-box-field').filter({ has: instructions });
			const clear = 'rgba(0, 0, 0, 0)';
			for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-light', 'ash-high-contrast-dark'] as const) {
				await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
				await navigation.getByRole('button', { name: 'Git', exact: true }).click();
				await expect(field).toHaveCSS('height', '88px');
				await expect(field).toHaveCSS('border-radius', '8px');
				const fill = await field.evaluate(element => getComputedStyle(element).backgroundColor);
				expect(fill).not.toBe(clear);
				const highContrast = theme.includes('high-contrast');
				if (highContrast) await expect(field).not.toHaveCSS('border-color', clear);
				else await expect(field).toHaveCSS('border-color', clear);
				await instructions.fill('One\nTwo\nThree\nFour');
				await expect(field).toHaveCSS('height', '112px');
				await expect(field).not.toHaveCSS('border-color', clear);
				if (highContrast) await expect(field).toHaveCSS('outline-style', 'solid');
				else await expect(field).not.toHaveCSS('background-color', fill);
				await instructions.fill('');
				await instructions.press('Tab');
				await expect(field).toHaveCSS('height', '88px');
				await expect(field).toHaveCSS('background-color', fill);
				await navigation.getByRole('button', { name: 'Environment', exact: true }).click();
				const directory = settings.locator('.ash-input-box-field').filter({ has: page.getByRole('textbox', { name: 'Directory path on the App Server host' }) });
				await expect(directory).toHaveCSS('background-color', fill);
				await expect(directory).toHaveCSS('border-radius', '8px');
			}
		});

		test('settings search keeps its size and restores the input surface on focus across themes', async function () {
			const { page } = browserTests;
			const sidebar = sessionsSettingsNavigation(page.locator('.ash-sessions-settings'));
			const models = sidebar.getByRole('button', { name: 'Models', exact: true });
			const modelRow = page.locator('.ash-models-settings-search-row');
			const fields = [
				sidebar.locator('.ash-sessions-settings-search > .ash-input-box-search'),
				modelRow.locator('.ash-input-box-search'),
			];
			const clear = 'rgba(0, 0, 0, 0)';
			const white = 'rgb(255, 255, 255)';
			const black = 'rgb(0, 0, 0)';
			for (const [theme, idle, hover, border, focused, focusBorder] of [
				['ash-light', 'rgb(239, 237, 234)', 'rgb(235, 233, 230)', clear, white, 'rgb(0, 120, 212)'],
				['ash-dark', 'rgb(32, 32, 31)', 'rgb(37, 37, 36)', clear, 'rgb(31, 31, 30)', 'rgb(0, 127, 212)'],
				['ash-high-contrast-light', white, white, black, white, black],
				['ash-high-contrast-dark', black, black, white, black, white],
			] as const) {
				await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
				await models.click();
				if (theme === 'ash-light') await page.screenshot({ path: browserTests.info.outputPath('models-search.png') });
				for (const field of fields) {
					const search = field.locator('input[type="search"]');
					await expect(field.locator('[data-ash-icon-id="search-large"]')).toBeVisible();
					await expect(field).toHaveCSS('height', '28px');
					await expect(field).toHaveCSS('border-radius', '8px');
					await expect(field).toHaveCSS('background-color', idle);
					await expect(field).toHaveCSS('border-color', border);
					await search.hover();
					await expect(field).toHaveCSS('background-color', hover);
					await search.click();
					await expect(field).toHaveCSS('background-color', focused);
					await expect(search).toHaveCSS('height', '28px');
					if (theme.includes('high-contrast')) {
						await expect(field).toHaveCSS('outline-color', focusBorder);
					} else {
						await expect.poll(() => field.evaluate(element => getComputedStyle(element).boxShadow)).toContain(`${focusBorder} 0px 0px 0px 1px`);
					}
					await expect(field).toHaveCSS('outline-width', '1px');
					await expect(field).toHaveCSS('outline-offset', '0px');
					await search.press('Tab');
					await expect(search).not.toBeFocused();
					await expect(field).toHaveCSS('outline-style', 'none');
					await expect(field).toHaveCSS('background-color', hover);
				}
			}
		});

		test('settings header and responsive panes preserve their geometry', async function () {
			const { page } = browserTests;
			const settings = page.getByRole('region', { name: 'Settings', exact: true });
			await expect(settings).toBeVisible();
			const viewport = page.viewportSize();
			if (!viewport) throw new Error('Browser test requires a viewport');
			await page.setViewportSize({ width: 1186, height: 887 });
			const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
			await expect(dialog).toHaveAttribute('aria-modal', 'true');
			await expect(dialog).toHaveCSS('transform', 'none');
			expect(await dialog.evaluate(element => element.matches(':modal'))).toBe(true);
			expect(await dialog.evaluate(element => getComputedStyle(element, '::backdrop').backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
			const bounds = (await dialog.boundingBox())!;
			expect(bounds.width).toBe(1024);
			expect(bounds.height).toBeCloseTo(887 * 0.9, 0);
			expect(bounds.x * 2 + bounds.width).toBeCloseTo(1186, 0);
			expect(bounds.y * 2 + bounds.height).toBeCloseTo(887, 0);
			await expect(page.locator('[data-part="editor"] .ash-sessions-settings')).toHaveCount(0);
			await expect(page.locator('[data-part="sidebar"] .ash-sessions-settings-sidebar')).toHaveCount(0);
			await expect(page.locator('.ash-sessions-sidebar-footer')).toBeVisible();
			const editorHeader = dialog.locator('.ash-modal-editor-header');
			await expect(editorHeader.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
			const fixedRowHeight = await editorHeader.evaluate(element => getComputedStyle(element).getPropertyValue('--ash-editor-toolbar-height').trim());
			expect(Number.parseFloat(fixedRowHeight)).toBeGreaterThan(0);
			await expect(editorHeader).toHaveCSS('height', fixedRowHeight);
			await expect(editorHeader.getByRole('button')).toHaveCount(1);
			await expect(settings.locator('.ash-editor-pane-toolbar')).toHaveCount(0);
			const close = sessionsSettingsCloseButton(settings);
			await expect(close).toBeVisible();
			const profile = sessionsSettingsNavigation(settings).getByRole('button', { name: 'Profile', exact: true });
			await expect(profile).toHaveAttribute('aria-current', 'page');
			await expect(profile).toBeInViewport();
			const categoryLabels = sessionsSettingsNavigation(settings).locator('.ash-button-label');
			expect(await categoryLabels.evaluateAll(labels => labels.filter(label => label.scrollWidth > label.clientWidth).map(label => label.textContent))).toEqual([]);
			await page.mouse.move(0, 0);
			await page.screenshot({ path: browserTests.info.outputPath('settings-modal.png') });
			await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Appearance', exact: true }).click();
			const category = settings.getByRole('heading', { name: 'Appearance', exact: true, level: 1 });
			await expect(category).toHaveCSS('clip-path', 'inset(50%)');
			await expect(settings.locator('.ash-sessions-settings-page-content')).toHaveCSS('padding-block-start', '16px');
			await profile.hover();
			const rowHover = await profile.evaluate(element => getComputedStyle(element).backgroundColor);
			expect(rowHover).not.toBe('rgba(0, 0, 0, 0)');
			await expect(settings.locator('.ash-sessions-settings-list').first()).toHaveCSS('border-top-width', '0px');
			const groups = settings.locator('.ash-sessions-settings-list:has(> .ash-configuration-setting)');
			const headings = ['Colors', 'Font', 'Chat', 'Accessibility'];
			await expect(groups).toHaveCount(headings.length);
			for (const name of headings) {
				await expect(settings.getByRole('heading', { name, exact: true })).toBeVisible();
			}
			await expect(groups.first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(groups.first()).toHaveCSS('outline-style', 'none');
			const row = groups.first().locator('.ash-configuration-setting').first();
			const title = row.locator('.ash-configuration-setting-title');
			const control = row.locator('button:visible, input:visible, select:visible, [role="combobox"]:visible').first();
			await expect(title).toHaveCSS('font-weight', '400');
			await expect(row).toHaveCSS('padding-block-start', '12px');
			await expect(row).toHaveCSS('padding-inline-end', '16px');
			const firstHeading = settings.getByRole('heading', { name: 'Colors', exact: true });
			await expect(firstHeading).toHaveCSS('font-size', '15px');
			const textStart = (await title.boundingBox())!.x;
			expect(await firstHeading.evaluate(element => element.getBoundingClientRect().left + parseFloat(getComputedStyle(element).paddingLeft))).toBeCloseTo(textStart, 0);
			const scrolledTitle = editorHeader.locator('.ash-sessions-settings-scrolled-title');
			const pageViewport = settings.locator('.ash-sessions-settings-page-scrollable > .ash-scrollbar-viewport');
			await expect(scrolledTitle).toHaveCount(0);
			await pageViewport.evaluate(element => {
				element.scrollTop = 160;
				element.dispatchEvent(new Event('scroll'));
			});
			await expect(scrolledTitle).toBeVisible();
			await expect(scrolledTitle).toHaveText('Appearance');
			await expect(scrolledTitle).toHaveAttribute('aria-hidden', 'true');
			await expect(editorHeader).toHaveCSS('border-bottom-width', '1px');
			await expect(editorHeader.getByRole('button')).toHaveCount(1);
			expect(await scrolledTitle.locator('.ash-sessions-settings-scrolled-title-text').evaluate(
				element => element.getBoundingClientRect().left + parseFloat(getComputedStyle(element).paddingLeft),
			)).toBeCloseTo(textStart, 0);
			await pageViewport.evaluate(element => {
				element.scrollTop = 0;
				element.dispatchEvent(new Event('scroll'));
			});
			await expect(scrolledTitle).toHaveCount(0);
			const content = settings.locator('.ash-sessions-settings-page-content');
			expect((await firstHeading.boundingBox())!.y).toBeCloseTo((await content.boundingBox())!.y + 16, 0);
			await expect(settings.locator('.ash-setting-item-actions')).toHaveCount(0);
			const description = row.locator('.ash-configuration-setting-description:not([hidden])');
			await expect(description).toHaveCSS('color', 'rgb(113, 113, 113)');
			await expect(description).toHaveCSS('line-height', '21px');
			await title.hover();
			await expect(row).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(description).toHaveCSS('color', 'rgb(97, 97, 97)');
			await title.click({ button: 'right' });
			const menu = settings.getByRole('menu');
			await expect(menu.getByRole('menuitem', { name: 'Copy Setting as JSON' })).toBeVisible();
			await expect(menu.getByRole('menuitem', { name: 'Copy Setting as JSON' }).locator('.ash-menu-leading-slot')).toHaveCSS('display', 'none');
			await page.keyboard.press('Escape');
			await expect(menu).toHaveCount(0);
			await control.press('Shift+F10');
			await expect(menu.getByRole('menuitem', { name: 'Copy Setting as JSON' })).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(menu).toHaveCount(0);
			await expect(control).toBeFocused();
			await expect(title).toHaveCSS('color', 'rgb(26, 26, 26)');
			await expect(firstHeading).toHaveCSS('color', 'rgb(26, 26, 26)');
			await expect(description).toHaveCSS('color', 'rgb(97, 97, 97)');
			const sidebar = sessionsSettingsNavigation(settings);
			const settingsPage = settings.locator('.ash-sessions-settings-page');
			const sidebarBounds = await sidebar.boundingBox();
			const pageBounds = await settingsPage.boundingBox();
			expect(sidebarBounds!.width).toBe(220);
			expect(pageBounds).not.toBeNull();
			expect(sidebarBounds!.x + sidebarBounds!.width).toBeLessThanOrEqual(pageBounds!.x + 1);
			const editorHeaderBounds = (await editorHeader.boundingBox())!;
			expect(pageBounds!.y).toBeCloseTo(editorHeaderBounds.y + editorHeaderBounds.height, 0);
			await page.setViewportSize({ width: 540, height: 500 });
			await expect(settings).toBeVisible();
			await expect(sidebar).toBeVisible();
			await expect(editorHeader).toHaveCSS('height', fixedRowHeight);
			const narrowSidebarBounds = await sidebar.boundingBox();
			const narrowPageBounds = await settingsPage.boundingBox();
			const narrowHeaderBounds = (await editorHeader.boundingBox())!;
			expect(narrowSidebarBounds).not.toBeNull();
			expect(narrowPageBounds).not.toBeNull();
			expect(narrowSidebarBounds!.y + narrowSidebarBounds!.height).toBeLessThanOrEqual(narrowPageBounds!.y + 1);
			expect(narrowSidebarBounds!.y).toBeCloseTo(narrowHeaderBounds.y + narrowHeaderBounds.height, 0);
			await expect(sidebar.getByRole('button', { name: 'Appearance', exact: true })).toBeInViewport({ ratio: 1 });
			await expect(sessionsSettingsNavigation(settings).getByRole('searchbox', { name: 'Search settings' })).toBeVisible();
			await page.screenshot({ path: browserTests.info.outputPath('settings-modal-narrow.png') });
			await page.setViewportSize(viewport);
			await close.click();
			await expect(settings).toHaveCount(0);
			await expect(page.getByRole('button', { name: 'Accounts', exact: true })).toBeFocused();
		});

		test('settings switches keep a borderless track and the same thumb color in both states', async function () {
			const { page } = browserTests;
			await sessionsSettingsNavigation(page.locator('.ash-sessions-settings')).getByRole('button', { name: 'Desktop app', exact: true }).click();
			const track = page.locator('[data-settings-item-id="chat.tips.enabled"] .ash-switch-track');
			const thumb = () => track.evaluate(element => {
				const style = getComputedStyle(element, '::after');
				return { color: style.backgroundColor, width: style.width, translate: style.translate };
			});
			await expect(track).toHaveCSS('height', '20px');
			await expect(track).toHaveCSS('border-style', 'none');
			const on = await thumb();
			expect(on).toMatchObject({ width: '16px', translate: '14px' });
			await track.click();
			await expect.poll(thumb).toEqual({ ...on, translate: '0px' });
			await expect(track).toHaveCSS('border-style', 'none');
		});

		test('model rows follow single-line settings height and switch alignment', async () => {
			const { page } = browserTests;
			const settings = page.getByRole('region', { name: 'Settings', exact: true });
			const navigation = sessionsSettingsNavigation(settings);
			const language = settings.getByRole('group', { name: 'Interface language', exact: true });
			const tips = settings.locator('[data-settings-item-id="chat.tips.enabled"]');
			const model = settings.locator('[data-settings-tree-item-id="models.catalog.fixture/layout-model"]');
			const right = (row: Locator) => row.locator('.ash-switch-track').evaluate(track => track.getBoundingClientRect().right);
			for (const width of [1440, 540]) {
				await page.setViewportSize({ width, height: 900 });
				await navigation.getByRole('button', { name: 'Desktop app', exact: true }).click();
				const height = (await language.boundingBox())!.height;
				const switchRight = await right(tips);
				await navigation.getByRole('button', { name: 'Models', exact: true }).click();
				await expect(model.getByRole('button', { name: 'Context size for Layout fixture' })).toBeVisible();
				await expect(model).toHaveCSS('height', `${height}px`);
				expect(await right(model)).toBeCloseTo(switchRight, 0);
				const title = (await model.locator('.ash-configuration-setting-title').boundingBox())!;
				const track = (await model.locator('.ash-switch-track').boundingBox())!;
				expect(Math.abs(title.y + title.height / 2 - track.y - track.height / 2)).toBeLessThan(1);
				await expect(model.getByRole('switch')).toHaveAccessibleName('Show Layout fixture in model picker');
				await expect(model.getByRole('switch')).toBeChecked();
			}
		});

		test('settings single-line controls share the same outer height across sections', async function () {
			const { page, info } = browserTests;
			const settings = page.getByRole('region', { name: 'Settings', exact: true });
			const navigation = sessionsSettingsNavigation(settings);
			await navigation.getByRole('button', { name: 'Desktop app', exact: true }).click();
			await expect(settings.getByRole('combobox', { name: 'Interface language' })).toHaveCSS('height', '28px');
			await navigation.getByRole('button', { name: 'Appearance', exact: true }).click();
			await expect(settings.locator('.ash-color-picker-input-value').first()).toHaveCSS('height', '28px');
			await navigation.getByRole('button', { name: 'Environment', exact: true }).click();
			const directory = settings.locator('.ash-input-box-field').filter({ has: page.getByRole('textbox', { name: 'Directory path on the App Server host' }) });
			await expect(directory).toHaveCSS('height', '28px');
			await navigation.getByRole('button', { name: 'Connections', exact: true }).click();
			const connect = settings.getByRole('button', { name: 'Connect: GitHub', exact: true });
			await expect(settings.getByRole('group', { name: 'GitHub', exact: true })).toHaveCSS('height', '52px');
			await expect(connect).toHaveCSS('height', '28px');
			await connect.focus();
			await expect(connect).toBeFocused();
			await expect(connect).toHaveCSS('height', '28px');
			await settings.screenshot({ path: info.outputPath('settings-control-height.png') });
		});

		test('language changes in place preserve the focused control, settings scroll position and navigation', async function () {
			const { page } = browserTests;
			const settings = page.locator('.ash-sessions-settings');
			const navigation = sessionsSettingsNavigation(settings);
			await navigation.getByRole('button', { name: 'Desktop app', exact: true }).click();
			const language = settings.locator('[data-settings-item-id="workbench.locale"]').getByRole('combobox');
			const control = (await language.elementHandle())!;
			await page.setViewportSize({ width: 1060, height: 440 });
			const viewport = settings.locator('.ash-sessions-settings-page-scrollable > .ash-scrollbar-viewport');
			const top = await viewport.evaluate(node => { node.scrollTop = 12; return node.scrollTop; });
			expect(top).toBeGreaterThan(0);
			for (const [option, label, general, tips, lang] of [
				['简体中文', '界面语言', '桌面应用', '使用提示', 'zh-CN'],
				['English', 'Interface language', 'Desktop app', 'Tips', 'en'],
			]) {
				await language.press('Enter');
				await page.getByRole('option', { name: option, exact: true }).click();
				await expect(language).toHaveAccessibleName(label);
				await expect(language).toHaveText(option);
				await expect(language).toBeFocused();
				await expect(page.locator('html')).toHaveAttribute('lang', lang);
				await expect(settings.getByRole('switch', { name: tips, exact: true })).toBeVisible();
				await expect(navigation.getByRole('button', { name: general, exact: true })).toHaveAttribute('aria-current', 'page');
				expect(await control.evaluate(element => element === document.activeElement)).toBe(true);
				expect(await viewport.evaluate(node => node.scrollTop)).toBe(top);
			}
		});

		test('settings dropdowns highlight on hover and while open without moving the selected value', async function () {
			const { page } = browserTests;
			const settings = page.getByRole('region', { name: 'Settings', exact: true });
			await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Desktop app', exact: true }).click();
			const location = settings.getByRole('combobox', { name: 'Interface language', exact: true });
			const tips = settings.getByRole('switch', { name: 'Tips', exact: true });
			const transparent = 'rgba(0, 0, 0, 0)';
			await expect(location).toHaveCSS('background-color', transparent);
			await expect(location).toHaveCSS('border-color', transparent);
			await expectIconLayout(location.locator('.ash-dropdown-indicator > .ash-icon'));
			const value = location.locator('.ash-dropdown-label');
			const bounds = await value.boundingBox();
			await location.hover();
			const hover = await location.evaluate(element => getComputedStyle(element).backgroundColor);
			expect(hover).not.toBe(transparent);
			await location.click();
			await page.mouse.move(0, 0);
			await expect(location).toHaveAttribute('aria-expanded', 'true');
			await expect(location).toHaveCSS('background-color', hover);
			const list = page.locator('.ash-select-box-list');
			await expect(list).toHaveCSS('padding', '6px');
			const surface = page.locator('.ash-context-view').filter({ has: list });
			await expect(surface).toHaveCSS('padding', '0px');
			await expectMenuSurface(surface);
			expect(await value.boundingBox()).toEqual(bounds);
			await page.keyboard.press('Escape');
			await expect(location).toBeFocused();
			await expect(settings.getByRole('group', { name: 'Interface language', exact: true })).toHaveCSS('background-color', transparent);
			await expect(location).toHaveCSS('background-color', transparent);
			await page.keyboard.press('Tab');
			await expect(settings.getByRole('button', { name: 'Manage keyboard shortcuts' })).toBeFocused();
			await page.keyboard.press('Tab');
			await expect(settings.getByRole('toolbar', { name: 'Follow-up behavior' }).getByRole('button', { name: 'Steer', pressed: true })).toBeFocused();
			await page.keyboard.press('Tab');
			await expect(tips).toBeFocused();
			await expect(location).toHaveCSS('border-color', transparent);
		});

		test('Desktop app keeps concise rows searchable and separates adjacent settings in each theme', async function () {
			const { page } = browserTests;
			const settings = page.getByRole('region', { name: 'Settings', exact: true });
			await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Desktop app', exact: true }).click();
			const location = settings.getByRole('group', { name: 'Terminal default location', exact: true });
			const language = settings.getByRole('group', { name: 'Interface language', exact: true });
			await expect(location).toHaveCount(0);
			await expect(language.getByRole('combobox')).toBeVisible();
			await expect(language.locator('.ash-configuration-setting-description:visible')).toHaveCount(0);
			await expect(settings.locator('[data-settings-item-id="sessions.diffEditor.wordWrap"], [data-settings-item-id="sessions.editor.wordWrap"]')).toHaveCount(0);
			await expect(settings.locator('[data-settings-item-id="sessions.diffEditor.viewMode"]')).toHaveCount(0);
			const tips = settings.locator('[data-settings-item-id="chat.tips.enabled"]');
			const separator = () => tips.evaluate(element => {
				const style = getComputedStyle(element, '::before');
				return { width: style.borderTopWidth, color: style.borderTopColor, inset: style.left };
			});
			for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-light', 'ash-high-contrast-dark']) {
				await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
				const line = await separator();
				expect(line.width).toBe('1px');
				expect(line.inset).toBe(await tips.evaluate(element => getComputedStyle(element).paddingLeft));
				if (theme.includes('high-contrast')) {
					expect(line.color).toBe(theme.endsWith('dark') ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)');
					await expect(language.getByRole('combobox')).toHaveCSS('border-color', line.color);
				} else {
					expect(line.color).toMatch(/^rgba\(.+, 0\.0\d+\)$/);
					await expect(language.getByRole('combobox')).toHaveCSS('border-color', 'rgba(0, 0, 0, 0)');
				}
			}
			const search = sessionsSettingsNavigation(settings).getByRole('searchbox');
			await search.fill('@id:terminal.integrated.defaultLocation');
			await expect(location).toHaveCount(0);
			await expect(language).toHaveCount(0);
			await search.fill('@id:workbench.locale');
			await expect(language.getByRole('combobox')).toBeVisible();
			await search.fill('@id:chat.tips.enabled');
			await expect(tips.getByRole('switch')).toBeVisible();
			expect((await separator()).width).toBe('0px');
		});

		test('settings Data group retains keyboard navigation on the web', async function () {
			const { page } = browserTests;
			const settings = page.getByRole('region', { name: 'Settings', exact: true });
			const navigation = sessionsSettingsNavigation(settings).getByRole('navigation', { name: 'Settings categories' });
			const basics = navigation.getByRole('group', { name: 'Basics', exact: true });
			const data = navigation.getByRole('group', { name: 'Data', exact: true });
			const archive = data.getByRole('button', { name: 'Archived', exact: true });
			await expect(basics.getByRole('button', { name: 'Archived', exact: true })).toHaveCount(0);
			await expect(navigation.getByRole('button', { name: 'Storage', exact: true })).toHaveCount(0);
			await expect(settings.getByRole('button', { name: 'Manage storage', exact: true })).toHaveCount(0);
			await basics.getByRole('button', { name: 'Voice', exact: true }).press('ArrowDown');
			await expect(navigation.getByRole('button', { name: 'Models', exact: true })).toBeFocused();
			await page.keyboard.press('End');
			const desktopApp = navigation.getByRole('button', { name: 'Desktop app', exact: true });
			await expect(desktopApp).toBeFocused();
			await expect(desktopApp).toHaveAttribute('aria-current', 'page');
			await desktopApp.press('ArrowUp');
			await expect(archive).toBeFocused();
			await expect(archive).toHaveAttribute('aria-current', 'page');
			await expect(settings.getByRole('heading', { name: 'Archived', exact: true, level: 1 })).toBeVisible();
		});

		test('settings categories, localization icons and search display their own contents', async function () {
			const { page } = browserTests;
			const settings = page.getByRole('region', { name: 'Settings', exact: true });
			const navigation = sessionsSettingsNavigation(settings).getByRole('navigation', { name: 'Settings categories' });
			await expect(settings.getByRole('heading', { name: 'Profile', exact: true, level: 1 })).toBeFocused();
			await expect(sessionsSettingsNavigation(settings).getByRole('searchbox')).not.toBeFocused();
			for (const category of await navigation.locator('[data-settings-category-id]').all()) {
				await category.click();
				await expect(category).toHaveAttribute('aria-current', 'page');
				await expect(settings.getByRole('heading', { name: 'Settings', exact: true })).toHaveCount(0);
			}
			for (const [section, categories] of [
				['Basics', ['Appearance', 'Voice']],
				['Assistant', ['Models', 'API Keys', 'Subscriptions', 'Agents']],
				['Tools', ['Tool catalog', 'Design', 'Code']],
				['Coding', ['Hooks', 'Connections', 'Git', 'Code Review', 'Environment']],
			] as const) {
				const group = navigation.getByRole('group', { name: section });
				for (const category of categories) {
					await expect(group.getByRole('button', { name: category, exact: true }).locator('.ash-icon')).toHaveCount(1);
				}
			}
			await expect(navigation.getByRole('button', { name: 'Code Intelligence', exact: true })).toHaveCount(0);
			await expect(navigation.getByRole('button', { name: 'Browser', exact: true })).toHaveCount(0);
			await expect(navigation.getByRole('button', { name: 'Computer Use', exact: true })).toHaveCount(0);
			await expect(navigation.getByRole('button', { name: 'Snapshot', exact: true })).toHaveCount(0);
			await expect(navigation.getByRole('button', { name: 'Account', exact: true })).toHaveCount(0);
			await expect(navigation.getByRole('button', { name: 'Tab', exact: true })).toHaveCount(0);
			await expect(navigation.getByRole('button', { name: 'Customize', exact: true })).toHaveCount(0);
			await expect(navigation.getByRole('button', { name: 'Voice', exact: true }).locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'voice-mode');
			const hooks = navigation.getByRole('button', { name: 'Hooks', exact: true });
			await expect(hooks.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'hook');
			await hooks.click();
			const hooksSection = settings.locator('[data-settings-tree-group-id="sessions.hooks.group"]');
			const events = hooksSection.locator('[data-settings-tree-group-id^="sessions.hooks."]');
			await expect(events).toHaveCount(33);
			const hookSearch = settings.getByRole('searchbox', { name: 'Search events, Hooks, commands, or paths' });
			await expect(hookSearch).toBeVisible();
			await expect(hookSearch.locator('..')).toHaveClass(/ash-input-box-search/);
			await page.screenshot({ path: browserTests.info.outputPath('hooks-search.png') });
			const hooksToolbar = page.locator('.ash-settings-section-editor-toolbar');
			const refresh = hooksToolbar.getByRole('button', { name: 'Refresh', exact: true });
			const tabs = hooksToolbar.getByRole('tablist', { name: 'Configuration scope' });
			await expect(tabs).toBeVisible();
			const globalHooks = tabs.getByRole('tab', { name: 'Global', exact: true });
			await expect(globalHooks).toHaveAttribute('aria-selected', 'true');
			await expect(globalHooks).toHaveAccessibleDescription('Current user configuration, applies across projects');
			await expect(refresh.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'refresh');
			await expect(settings.getByRole('heading', { name: 'Settings', exact: true })).toHaveCount(0);
			await expect(settings.getByRole('heading', { name: 'Hooks', exact: true, level: 1 })).toBeVisible();
			await expect(settings.getByText(/Choose a scope to edit its TOML/)).toHaveCount(0);
			await expect(settings.getByRole('button', { name: 'Configure Hooks…' })).toHaveCount(0);
			const showEvents = hooksSection.getByRole('button', { name: 'All trigger events · 33', exact: true });
			await expect(showEvents).toHaveAttribute('aria-expanded', 'false');
			await showEvents.press('Enter');
			await expect(showEvents).toHaveAttribute('aria-expanded', 'true');
			const tabsBounds = (await globalHooks.boundingBox())!;
			const refreshBounds = (await refresh.boundingBox())!;
			const firstEventBounds = (await events.first().boundingBox())!;
			expect(tabsBounds.y + tabsBounds.height).toBeLessThanOrEqual(firstEventBounds.y);
			expect(refreshBounds.x).toBeGreaterThan(tabsBounds.x + tabsBounds.width);
			await refresh.press('Escape');
			await expect(settings).toHaveCount(0);
			await page.getByRole('button', { name: 'Accounts', exact: true }).click();
			await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
			const desktop = navigation.getByRole('button', { name: 'Desktop app', exact: true });
			await desktop.click();
			await expect(hooksSection).toHaveCount(0);
			await expect(settings.getByRole('heading', { name: 'Desktop app', exact: true, level: 1 })).toBeVisible();
			await expect(desktop).toHaveAttribute('aria-current', 'page');
			const selection = await desktop.evaluate(element => getComputedStyle(element).backgroundColor);
			expect(selection).not.toBe('rgba(0, 0, 0, 0)');
			await hooks.hover();
			await expect(hooks).not.toHaveCSS('background-color', selection);
			await expect(desktop).toHaveCSS('background-color', selection);
			await expect(settings.locator('[data-settings-tree-group-id="dictation.models"]')).toHaveCount(0);
			await expect(settings.locator('[data-configuration-key="accessibility.verbosity.sessionsActivityBar"]')).toHaveCount(0);
			await expect(settings.locator('[data-configuration-key="accessibility.verbosity.sessionsSettings"]')).toHaveCount(0);
			const chatTips = settings.locator('[data-settings-item-id="chat.tips.enabled"]');
			const chatTipsSwitch = chatTips.getByRole('switch', { name: 'Tips', exact: true });
			await expect(chatTipsSwitch).toBeChecked();
			await chatTips.getByText('Tips', { exact: true }).click();
			await expect(chatTipsSwitch).toBeChecked();
			await chatTips.locator('.ash-switch-track').click();
			await expect(chatTipsSwitch).not.toBeChecked();
			await navigation.getByRole('button', { name: 'Voice', exact: true }).click();
			await expect(settings.getByRole('heading', { name: 'Voice', exact: true })).toBeVisible();
			await expect(settings.locator('[data-configuration-key="dictation.backend"]')).toBeVisible();
			await expect(settings.locator('[data-settings-tree-group-id="dictation.models"]')).toBeVisible();
			await navigation.getByRole('button', { name: 'Appearance' }).click();
			await expect(settings.getByRole('heading', { name: 'Colors', exact: true })).toBeVisible();
			await expect(settings.locator('[data-configuration-key="sessions.activityBar.compact"]')).toHaveCount(0);
			await navigation.getByRole('button', { name: 'Desktop app' }).click();
			await expect(settings.locator('[data-settings-tree-group-id="dictation.models"]')).toHaveCount(0);
			await expect(navigation.getByRole('button', { name: 'Archived', exact: true })).toBeVisible();
			await expect(navigation.getByRole('button', { name: 'Worktree', exact: true })).toHaveCount(0);
			await expect(navigation.getByRole('button').last()).toHaveAccessibleName('Desktop app');
			await expect(navigation.getByRole('button', { name: 'Keyboard shortcuts', exact: true })).toHaveCount(0);
			await expect(navigation.getByRole('group', { name: 'Management', exact: true })).toHaveCount(0);
			await navigation.getByRole('button', { name: 'Appearance' }).click();
			await expect(settings.getByRole('heading', { name: 'Colors', exact: true })).toBeVisible();
			await expect(settings.locator('[data-configuration-key="workbench.dockSetting"]')).toHaveCount(0);
			const searchSettings = sessionsSettingsNavigation(settings).getByRole('searchbox', { name: 'Search settings' });
			await expect(searchSettings).toHaveAttribute('placeholder', 'Search');
			await expect(sessionsSettingsNavigation(settings).locator('.ash-sessions-settings-search [data-ash-icon-id="search-large"]')).toBeVisible();
			await searchSettings.fill('layout');
			await expect(settings.getByRole('heading', { name: 'Appearance', exact: true })).toBeVisible();
			await expect(settings.getByRole('heading', { name: 'Search results' })).toBeVisible();
			await searchSettings.fill('unmatched-setting');
			await expect(settings.getByText('No settings found.')).toBeVisible();
			await navigation.getByRole('button', { name: 'Appearance' }).click();
		});

		test('Appearance retains icon sizes and closing settings restores Accounts focus', async function () {
			const { page } = browserTests;
			const settings = page.getByRole('region', { name: 'Settings', exact: true });
			const activityNavigation = page.locator('.ash-sessions-activity-content');
			const accounts = page.getByRole('button', { name: 'Accounts', exact: true });
			await sessionsSettingsNavigation(settings).getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Appearance' }).click();
			await sessionsSettingsCloseButton(settings).click();
			await expect(settings).toHaveCount(0);
			await expect(accounts).toBeFocused();
			await expectActivityIconSize(activityNavigation, 20, 6);
			await accounts.click();
			await expect(page.getByRole('menuitem', { name: 'Account', exact: true })).toHaveCount(0);
			await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
			await expect(settings.getByRole('heading', { name: 'Profile', exact: true, level: 1 })).toBeFocused();
			await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Appearance', exact: true }).click();
			await sessionsSettingsNavigation(settings).getByRole('searchbox').press('Escape');
			await expect(settings).toHaveCount(0);
			await expect(accounts).toBeFocused();
		});

	});

	test('Settings keeps the home effect mounted behind the backdrop in light and dark themes', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1186, height: 887 });
		await page.goto('/sessions.html?homeEffect&profileUsage&catalog&locale=zh-CN');
		const canvas = page.locator('.ash-sessions-chat-slot.active > .ash-mod-home-effect > .ash-mod-home-canvas');
		const dialog = page.getByRole('dialog', { name: '设置', exact: true });
		const settings = dialog.getByRole('region', { name: '设置', exact: true });
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		for (const theme of ['ash-light', 'ash-dark']) {
			await page.evaluate(theme => window.ashSessionsIntegration.updateConfiguration('workbench.colorTheme', theme), theme);
			await expect(page.locator('.ash-workbench')).toHaveAttribute('data-color-theme', theme);
			await expect(canvas).toBeVisible();
			const original = await canvas.elementHandle();
			await page.keyboard.press('ControlOrMeta+,');
			await expect(settings.getByRole('heading', { name: '个人资料', level: 1, exact: true })).toBeFocused();
			await expect(settings.getByRole('slider', { name: 'Token 活动' })).toBeVisible();
			await expect(dialog).toHaveCSS('transform', 'none');
			await expect(canvas).toBeVisible();
			expect(await canvas.evaluate((element, original) => element === original, original)).toBe(true);
			await page.mouse.move(0, 0);
			await page.screenshot({ path: info.outputPath(`settings-${theme}.png`) });
			await page.mouse.click(12, 150);
			await expect(dialog).toBeHidden();
			expect(await canvas.evaluate((element, original) => element === original, original)).toBe(true);
		}
	});

	for (const mode of ['Chat', 'Code']) {
		test(`Settings returns to the retained ${mode} draft and workspace`, async () => {
			const { page } = browserTests;
			await page.setViewportSize({ width: 1440, height: 900 });
			await page.goto('/sessions.html?multiHost&catalog');
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			const modeControl = page.locator('.ash-window-mode-control');
			const modeButton = modeControl.getByRole('button', { name: mode === 'Chat' ? 'Ash' : 'Code', exact: true });
			await modeButton.click();
			const conversation = page.locator('[data-part="sessions"]');
			const editor = page.locator('[data-part="editor"]');
			const composerEditor = conversation.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor');
			const input = composerEditor.getByRole('textbox');
			if (mode === 'Code') {
				await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
				await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
				await expect(editor.locator('.ash-sessions-files-view')).toBeVisible();
			}
			await input.focus();
			await page.keyboard.insertText(`Unsent ${mode} settings draft`);
			const composer = await input.elementHandle();
			const sidebar = page.locator('[data-part="sidebar"]');
			const workspace = await sidebar.getAttribute('data-active-composite');
			const sidebarBounds = await sidebar.boundingBox();
			const conversationBounds = await conversation.boundingBox();
			const editorBounds = await editor.boundingBox();
			await page.keyboard.press('ControlOrMeta+,');
			const settings = page.getByRole('region', { name: 'Settings', exact: true });
			await expect(settings.getByRole('heading', { name: 'Profile', exact: true, level: 1 })).toBeFocused();
			await page.keyboard.press('ControlOrMeta+b');
			await expect(sidebar).toHaveAttribute('data-active-composite', workspace!);
			await expect.poll(() => sidebar.boundingBox()).toEqual(sidebarBounds);
			await expect.poll(() => conversation.boundingBox()).toEqual(conversationBounds);
			await expect.poll(() => editor.boundingBox()).toEqual(editorBounds);
			const titlebar = page.locator('.ash-sessions-titlebar-frame');
			await expect(titlebar).toBeVisible();
			await expect(modeControl).toBeVisible();
			const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
			await expect(dialog.locator('.ash-modal-editor-header').getByRole('button')).toHaveCount(1);
			if (mode === 'Chat') await page.mouse.click(10, 100);
			else await page.keyboard.press('Escape');
			await expect(settings).toHaveCount(0);
			await expect(sidebar).toHaveAttribute('data-active-composite', workspace!);
			await expect.poll(() => sidebar.boundingBox()).toEqual(sidebarBounds);
			await expect(titlebar).toBeVisible();
			await expect(modeButton).toBeVisible();
			await expect(page.locator('.ash-sessions-titlebar').getByRole('menuitem', { name: 'Application menu', exact: true })).toBeVisible();
			await expect(modeButton).toHaveAttribute('aria-pressed', 'true');
			await expect(input).toBeFocused();
			await expect(composerEditor).toContainText(`Unsent ${mode} settings draft`);
			expect(await input.evaluate((element, original) => element === original, composer)).toBe(true);
			await expect.poll(() => conversation.boundingBox()).toEqual(conversationBounds);
			await expect.poll(() => editor.boundingBox()).toEqual(editorBounds);
			if (mode === 'Code') await expect(editor.locator('.ash-sessions-files-view')).toBeVisible();
		});
	}


	test('Scheduled messages open from the matching session row only', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&automations&scheduledMessage&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const list = page.locator('.ash-sessions-list:visible');
		const indicator = list.getByRole('button', { name: '定时消息 (1)' });
		await expect(indicator).toHaveCount(1);
		const row = list.locator('.ash-sessions-list-row').filter({ hasText: 'Task from Host A' });
		const trailing = row.locator('.ash-sessions-list-trailing');
		await expect(trailing.locator('.ash-session-scheduled-indicator')).toHaveCount(1);
		const initial = (await indicator.boundingBox())!;
		expect((await trailing.boundingBox())!.width).toBeCloseTo(initial.width, 0);
		await row.hover();
		const more = trailing.locator('.ash-sessions-list-actions');
		await expect(more).toHaveCSS('opacity', '1');
		const clock = (await indicator.boundingBox())!;
		expect(clock.x + clock.width).toBeLessThanOrEqual((await more.boundingBox())!.x);
		await indicator.press('Enter');
		const card = page.locator('.ash-session-scheduled-card');
		await expect(card).toContainText('Check the pending build');
		await expect(card.getByRole('button', { name: '立即发送' })).toBeEnabled();
		await page.keyboard.press('Escape');
		await expect(card).toBeHidden();
	});

	test('Inbox advances after a reply and offers a return to the original session', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&inbox&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const inbox = page.getByRole('button', { name: /^收件箱/u });
		await inbox.click();
		await page.getByRole('button', { name: 'Task from Host A 未读回复' }).click();
		const input = page.locator('.ash-sessions-chat-slot.active form.ash-chat-input-container').getByRole('textbox');
		await expect(input).toBeFocused();
		const editor = new Editor(page.locator('.ash-sessions-chat-slot.active .ash-chat-input-part'));
		await editor.waitForTypeInEditor('Continue');
		await editor.input.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions)).toMatchObject([{ host: 'Host A', text: 'Continue' }]);
		const prompt = page.getByRole('dialog', { name: '会话位置' });
		await expect(prompt).toContainText('收件箱已打开下一个会话。可返回“Task from Host A”。');
		await prompt.getByRole('button', { name: '返回会话' }).click();
		await expect(prompt).toBeHidden();
		await expect(input).toBeFocused();
	});

	test('Inbox follows the workspace mode and keeps unanswered requests after opening them', async function () {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?multiHost&inbox&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const modes = page.locator('.ash-window-mode-control');
		const code = modes.getByRole('button', { name: 'Code', exact: true });
		const chat = modes.getByRole('button').first();
		const inbox = page.getByRole('button', { name: /^收件箱/u });
		const panel = page.getByRole('dialog', { name: '收件箱', exact: true });
		const footer = page.locator('.ash-sessions-sidebar-footer');
		const expectEvenInsets = () => expect.poll(async () => {
			const bounds = (await panel.locator('..').boundingBox())!;
			const sidebar = (await footer.boundingBox())!;
			return [Math.round(bounds.x - sidebar.x), Math.round(sidebar.x + sidebar.width - bounds.x - bounds.width)];
		}).toEqual([12, 12]);
		const icon = inbox.locator('[data-ash-icon-id="inbox"]');
		await expect(icon).toHaveCSS('font-family', '"Ash UI Variable"');
		await expect(icon).toHaveCSS('font-size', '20px');
		await inbox.hover();
		const sidebarToggle = page.locator('[data-action-id="ash.sessions.toggleSidebar"] button');
		for (const button of [inbox, sidebarToggle]) {
			await expect(button).toHaveCSS('width', '28px');
			await expect(button).toHaveCSS('height', '28px');
		}
		await chat.click();
		await expect(inbox).toHaveAccessibleName('收件箱');
		await inbox.press('Enter');
		await expect(panel).toContainText('没有需要关注的会话。');
		await expectEvenInsets();
		await page.keyboard.press('Escape');
		await expect(inbox).toBeFocused();
		await inbox.press('Alt+F1');
		await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/使用 Tab 聚焦收件箱/u);
		await page.keyboard.press('Escape');
		await expect(inbox).toBeFocused();

		await code.click();
		await expect(inbox).toHaveAccessibleName('收件箱，2 个会话需要关注');
		await sidebarToggle.click();
		await expect(footer).toBeHidden();
		await sidebarToggle.click();
		await expect(inbox).toBeVisible();
		await expect(inbox).toHaveAccessibleName('收件箱，2 个会话需要关注');
		await expect(inbox.locator('.ash-sessions-inbox-dot')).toBeVisible();
		const accounts = footer.getByRole('button', { name: '账户', exact: true });
		const accountBounds = (await accounts.boundingBox())!;
		const inboxBounds = (await inbox.boundingBox())!;
		expect(accountBounds.x + accountBounds.width).toBeLessThanOrEqual(inboxBounds.x);
		expect(inboxBounds.y + inboxBounds.height / 2).toBeCloseTo(accountBounds.y + accountBounds.height / 2);
		await inbox.press('Enter');
		const waiting = panel.getByRole('button', { name: 'Task from Host B 等待你的输入' });
		const unread = panel.getByRole('button', { name: 'Task from Host A 未读回复' });
		await expect(waiting).toBeVisible();
		await expect(unread).toBeVisible();
		await expectEvenInsets();
		const panelBounds = (await panel.boundingBox())!;
		expect(panelBounds.y + panelBounds.height).toBeLessThan(inboxBounds.y);
		await page.screenshot({ path: info.outputPath('sessions-inbox-zh-CN.png') });
		await expect(waiting).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(unread).toBeFocused();
		await page.keyboard.press('Shift+Tab');
		await page.keyboard.press('Enter');
		await expect(panel).toBeHidden();
		await expect(inbox).toHaveAccessibleName('收件箱，2 个会话需要关注');

		await inbox.press('Enter');
		await unread.press('Enter');
		await expect(inbox).toHaveAccessibleName('收件箱，1 个会话需要关注');
		await expect(page.locator('.ash-sessions-chat-slot.active form.ash-chat-input-container').getByRole('textbox')).toBeFocused();
		await chat.click();
		await expect(inbox).toHaveAccessibleName('收件箱');
		await code.click();
		await expect(inbox).toHaveAccessibleName('收件箱，1 个会话需要关注');

		await inbox.click();
		const previousWidth = (await footer.boundingBox())!.width;
		await page.locator('.ash-primary-sidebar-sash').press('ArrowRight');
		// Moving keyboard focus to the sash dismisses the menu.
		await expect(panel).toBeHidden();
		await expect.poll(async () => (await footer.boundingBox())!.width).toBeGreaterThan(previousWidth);
		await inbox.press('Enter');
		await expectEvenInsets();
		await inbox.click();
		await expect(panel).toBeHidden();
	});

	test('Inbox and Accounts stay in the sidebar footer', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&inbox&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const footer = page.getByRole('toolbar', { name: '侧栏操作', exact: true });
		const inbox = footer.getByRole('button', { name: '收件箱，2 个会话需要关注' });
		const accounts = page.getByRole('button', { name: '账户', exact: true });
		const accountMenu = page.locator('.ash-sessions-account-menu');
		await accounts.focus();
		const sidebar = page.locator('[data-part="sidebar"]');
		const sidebarFooter = sidebar.getByRole('toolbar', { name: '侧栏操作', exact: true });
		await expect(sidebarFooter).toHaveAttribute('aria-orientation', 'horizontal');
		await expect(sidebarFooter.getByRole('button', { name: '账户', exact: true })).toBeFocused();
		await expect(accounts).toHaveText('账户');
		await expect(accounts).toHaveCSS('height', '28px');
		await expect(inbox).toHaveCSS('width', '28px');
		await expect(inbox).toHaveCSS('height', '28px');
		const [sidebarBounds, footerBounds, accountBounds, footerInboxBounds] = await Promise.all(
			[sidebar, sidebarFooter, accounts, inbox].map(locator => locator.boundingBox()),
		);
		expect(footerBounds!.y + footerBounds!.height).toBeCloseTo(sidebarBounds!.y + sidebarBounds!.height - 8);
		expect(accountBounds!.x + accountBounds!.width).toBeLessThan(footerInboxBounds!.x);
		expect(accountBounds!.y).toBeCloseTo(footerInboxBounds!.y);
		await accounts.press('Enter');
		await expect(accountMenu).toHaveClass(/ash-sessions-sidebar-account-menu/);
		await expectAccountMenuAlignment(accountMenu, accounts);
		await page.keyboard.press('Escape');
		await expect(accountMenu).toBeHidden();
		await expect(accounts).toBeFocused();
		await accounts.press('Enter');
		await expect(accountMenu).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(accounts).toHaveAttribute('aria-expanded', 'false');
	});

	test('Inbox waits for a background PR required check before showing it as ready to merge', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&inboxMergeReady&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const inbox = page.getByRole('button', { name: /^收件箱/u });
		await inbox.press('Enter');
		const panel = page.getByRole('dialog', { name: '收件箱', exact: true });
		const ready = panel.getByRole('button', { name: 'Task from Host B 可合并' });
		await expect.poll(() => page.evaluate(() => window.ashSessionsIntegration.multiHost!.requiredCheckReads())).toBeGreaterThan(0);
		await expect(panel).toContainText('没有需要关注的会话。');
		await expect(ready).toHaveCount(0);
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.completeRequiredCheck());
		await expect(inbox).toHaveAccessibleName('收件箱，1 个会话需要关注');
		await expect(ready).toBeVisible();
		await page.keyboard.press('Tab');
		await expect(ready).toBeFocused();
		await ready.press('Enter');
		await expect(panel).toBeHidden();
		await expect(page.locator('.ash-sessions-chat-slot.active form.ash-chat-input-container').getByRole('textbox')).toBeFocused();
	});

	test('Inbox shows and dismisses independent PR notifications in the existing sidebar popover', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&inboxPullRequestEvents&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const inbox = page.getByRole('button', { name: '收件箱，1 个会话需要关注' });
		await expect(inbox).toBeVisible();
		await inbox.press('Enter');
		const panel = page.getByRole('dialog', { name: '收件箱', exact: true });
		const review = panel.getByRole('button', { name: 'Task from Host B 待处理的 Copilot 审查评论' });
		const failure = panel.getByRole('button', { name: 'Task from Host B CI 检查失败' });
		const merged = panel.getByRole('button', { name: 'Task from Host B 拉取请求已合并' });
		await expect(failure).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(review).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(merged).toBeFocused();
		await failure.press('Shift+F10');
		await page.getByRole('menuitem', { name: '关闭通知', exact: true }).click();
		await expect(failure).toHaveCount(0);
		await expect(review).toBeVisible();
		await expect(merged).toBeVisible();
		await merged.press('Enter');
		await expect(panel).toBeHidden();
	});

	test('Discussions runs local Bots only for an outgoing mention and restores the local group', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?discussions&multiHost&sideThreads&inbox&botsInbox&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: '讨论', exact: true }).click();
		await page.getByRole('button', { name: '新建讨论', exact: true }).click();
		await page.getByRole('option', { name: /审查员/ }).click();
		await page.getByRole('option', { name: /顾问/ }).click();
		await page.keyboard.press('Enter');
		await expect(page.getByText('讨论主题', { exact: true })).toBeVisible();
		await page.keyboard.press('ControlOrMeta+A');
		await page.keyboard.insertText('编辑器性能优化');
		await page.keyboard.press('Enter');
		const view = page.locator('.ash-discussion');
		await expect(view.locator('header')).toContainText('本机讨论');
		const input = view.getByRole('textbox');
		await input.fill('先讨论滚动性能。');
		await input.press('Enter');
		await expect(view.getByRole('article')).toHaveCount(1);
		await input.fill('@advisor 有哪些可以改进的地方？');
		await input.press('Enter');
		await expect(view.getByRole('article')).toHaveCount(3);
		await expect(view.getByRole('log')).toContainText('顾问');
		expect(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls.filter(c => c.method === 'send').length)).toBe(1);
		const sessions = page.locator('.ash-sessions-list:visible');
		await expect(sessions.getByRole('button', { name: '编辑器性能优化', exact: true })).toHaveAttribute('aria-current', 'page');
		await sessions.getByRole('button', { name: /^general(?:\.|$)/u }).click();
		await sessions.getByRole('button', { name: '编辑器性能优化', exact: true }).click();
		await expect(view.getByRole('article')).toHaveCount(3);
		await input.fill('@advisor，@code-review 先从哪里开始？');
		await input.press('Enter');
		await expect(view.getByRole('article')).toHaveCount(6);
		await expect(view.getByRole('log')).toContainText('基准数据');
		await expect(view.getByRole('log')).toContainText('重复读取元素尺寸');
		await page.mouse.move(5, 5);
		await page.screenshot({ path: info.outputPath('discussion-local.png') });
		await expect(sessions.getByRole('button', { name: /^编辑器性能优化/u })).toHaveCount(1);
		await expect(page.getByRole('treeitem', { name: 'Alice' })).toBeVisible();
		await page.screenshot({ path: info.outputPath('discussion-contacts.png') });
		await input.fill('记录滚动性能');
		await view.getByRole('button', { name: '发起任务' }).click();
		await page.getByRole('option', { name: /顾问/ }).click();
		const confirm = page.getByRole('dialog');
		await expect(confirm).toContainText('记录滚动性能');
		expect(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls.filter(c => c.method === 'send').length)).toBe(3);
		await confirm.getByRole('button', { name: '发起任务' }).click();
		await expect(view.locator('.ash-discussion-jobs')).toContainText('滚动性能已记录。');
		await expect(view.getByRole('log')).not.toContainText('滚动性能已记录。');
		await view.getByRole('button', { name: '分享回复' }).click();
		await expect(view.getByRole('log')).toContainText('滚动性能已记录。');
		await view.getByRole('button', { name: '让机器人回复本机发出的每条消息' }).click();
		await input.fill('再给出两点建议。');
		await input.press('Enter');
		await expect(view.getByRole('article')).toHaveCount(11);
		expect(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls.filter(c => c.method === 'send').length)).toBe(6);
		await view.getByRole('button', { name: '删除本机讨论' }).click();
		await confirm.getByRole('button', { name: '删除本机讨论' }).click();
		await expect(sessions.getByRole('button', { name: '编辑器性能优化', exact: true })).toHaveCount(0);
	});

	test('Discussions adds a person to a new Bot group and reviews a reply before publishing', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?discussions&multiHost&sideThreads&inbox&botsInbox');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Discussions', exact: true }).click();
		await page.locator('.ash-contacts-editor').getByRole('treeitem', { name: 'Reviewer' }).click();
		await page.getByRole('button', { name: 'Start a discussion with Reviewer' }).click();
		await page.getByRole('option', { name: /Alice/ }).click();
		await page.keyboard.press('Enter');
		await expect(page.getByText('Discussion topic', { exact: true })).toBeVisible();
		await page.keyboard.press('ControlOrMeta+A');
		await page.keyboard.insertText('Release group');
		await page.keyboard.press('Enter');
		const view = page.locator('.ash-discussion');
		await expect(view.locator('header')).toContainText('Alice');
		await expect(view.locator('header')).toContainText('@code-review');
		await expect(view.getByRole('log')).not.toContainText('I reviewed the change.');
		const input = view.getByRole('textbox');
		await input.fill('@code-review Can we ship?');
		await expect(view.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
		await input.press('Enter');
		await expect(view.locator('.ash-discussion-jobs')).toContainText('The change is ready for review.');
		await expect(view.getByRole('log')).not.toContainText('The change is ready for review.');
		await view.getByRole('button', { name: 'Share Reply' }).click();
		await expect(view.getByRole('log')).toContainText('The change is ready for review.');
		await expect(view.getByRole('log')).toContainText('shared by Lance');
		await expect(view.getByRole('article')).toHaveCount(2);
		await expect(page.locator('.ash-sessions-titlebar-widget')).toBeHidden();
		await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeHidden();
		await page.screenshot({ path: info.outputPath('discussion-group.png') });
	});

	test('Discussions shares the message list with channels and restores drafts without sharing Bot history', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?discussions&multiHost&sideThreads&inbox&botsInbox');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Discussions', exact: true }).click();
		const list = page.locator('.ash-sessions-list:visible');
		await list.getByRole('button', { name: /^general(?:\.|$)/u }).click();
		const view = page.locator('.ash-discussion');
		const input = view.getByRole('textbox');
		await input.fill('Review the release');
		await expect(view.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
		await input.press('Enter');
		await expect(view.getByRole('log')).toContainText('Review the release');
		await view.getByRole('button', { name: 'Pin', exact: true }).click();
		await expect(list.locator('[data-section="pinned"]')).toBeVisible();
		await input.fill('Unsent question');
		const general = list.getByRole('button', { name: /^general(?:\.|$)/u });
		await expect(general).toHaveCount(1);
		await expect(general).toHaveAccessibleDescription('Draft · Unsent question');
		const design = list.getByRole('button', { name: /^design(?:\.|$)/u });
		await expect(design).toHaveAccessibleDescription(/Unread$/);
		await design.click();
		await expect(design).not.toHaveAccessibleDescription(/Unread$/);
		await expect(input).toHaveValue('');
		await expect(view.getByRole('log')).not.toContainText('Review the release');
		await general.click();
		await expect(input).toHaveValue('Unsent question');
		await expect(view.getByRole('log')).toContainText('Review the release');
		await expect(view.getByRole('button', { name: 'Shared Notes' })).toBeVisible();
		await expect(view.getByRole('button', { name: 'Call' })).toBeVisible();
		await page.screenshot({ path: info.outputPath('discussion.png') });
		await expect(list.getByRole('treeitem', { name: 'desktop' })).toHaveCount(0);
		await page.getByRole('button', { name: 'Discussion Space', exact: true }).click();
		const tree = page.locator('.ash-contacts-editor .ash-collab-content').getByRole('tree');
		await expect(tree.getByRole('treeitem', { name: 'general', exact: true })).toHaveAttribute('aria-selected', 'true');
		await tree.getByRole('treeitem', { name: 'design', exact: true }).click();
		await expect(view.locator('header')).toContainText('design');
		await expect(input).toHaveValue('');
		await general.click();
		await expect(input).toHaveValue('Unsent question');
		await expect(tree.getByRole('treeitem', { name: 'general', exact: true })).toHaveAttribute('aria-selected', 'true');
	});

	test('Discussions keeps unused roles in Contacts and opens a draft from Code Recents', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&sideThreads&inbox&botsInbox&customBotRows&emptyBotHistory');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Discussions', exact: true }).click();
		const list = page.locator('.ash-discussion-list');
		await expect(list.getByRole('treeitem')).toHaveCount(5);
		await expect(list.getByRole('treeitem', { name: 'Advisor' })).toBeVisible();
		const groups = list.locator('.ash-list-fit-content > .ash-scrollbar-viewport');
		await expect(groups).toHaveCount(2);
		expect(await groups.evaluateAll(items => items.every(item => item.clientHeight === item.scrollHeight))).toBe(true);
		await expect(list.getByRole('treeitem', { name: 'project-helper' })).toBeVisible();
		await list.getByRole('treeitem', { name: 'Advisor' }).click();
		const input = page.locator('.ash-bots-page .ash-chat-input-editor .stanza-editor').getByRole('textbox');
		await input.focus();
		await page.keyboard.insertText('Unsent plan');
		await list.getByRole('treeitem', { name: 'Reviewer' }).click();
		const sessions = page.locator('.ash-sessions-list:visible');
		const draft = sessions.getByRole('button', { name: 'Advisor', exact: true });
		await expect(draft).toHaveAccessibleDescription('Draft');
		await expect(sessions.getByRole('button', { name: 'Issue', exact: true })).toHaveCount(0);
		await draft.click();
		await expect(draft).toHaveAttribute('aria-current', 'page');
		await expect(page.locator('.ash-bots-page .ash-chat-input-editor')).toContainText('Unsent plan');
		const titlebar = page.locator('[data-part="titlebar"]');
		const back = titlebar.getByRole('button', { name: 'Back', exact: true });
		await back.click();
		await expect(page.locator('.ash-bots-page')).toHaveAccessibleName('Reviewer');
		await titlebar.getByRole('button', { name: 'Forward', exact: true }).click();
		await expect(page.locator('.ash-bots-page .ash-chat-input-editor')).toContainText('Unsent plan');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'New Session', exact: true }).click();
		await expect(page.locator('.ash-bots-page')).toBeHidden();
		await expect(draft).not.toHaveAttribute('aria-current', 'page');
		await draft.click();
		await expect(page.locator('.ash-bots-page .ash-chat-input-editor')).toContainText('Unsent plan');
	});

	test('Discussions reuses a direct chat from Contacts and New Discussion', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&sideThreads&inbox&botsInbox&discussions');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Discussions', exact: true }).click();
		const list = page.locator('.ash-discussion-list');
		const search = list.getByRole('searchbox');
		await search.fill('nobody');
		await expect(list.getByRole('status')).toHaveText('No matching contacts.');
		await search.press('Escape');
		await expect(search).toHaveValue('');
		await expect(search).toBeFocused();
		await search.fill('alice');
		await list.getByRole('treeitem', { name: 'Alice' }).click();
		const view = page.locator('.ash-discussion');
		await expect(view.locator('header')).toContainText('Alice');
		const input = view.getByRole('textbox');
		await input.fill('Hello Alice');
		await input.press('Enter');
		const sessions = page.locator('.ash-sessions-list:visible');
		const alice = sessions.getByRole('button', { name: 'Alice', exact: true });
		await expect(alice).toHaveAccessibleDescription('Hello Alice');
		await sessions.getByRole('button', { name: /^design(?:\.|$)/u }).click();
		await expect(alice).toHaveAccessibleDescription('Hello Alice');
		await page.getByRole('button', { name: 'New Discussion', exact: true }).click();
		await page.getByRole('option', { name: /Alice/ }).click();
		await page.keyboard.press('Enter');
		await expect(view.getByRole('log')).toContainText('Hello Alice');
		await expect(alice).toHaveCount(1);
		await page.getByRole('button', { name: 'Discussion Space', exact: true }).click();
		await page.getByRole('button', { name: 'Members and Permissions', exact: true }).click();
		await page.getByRole('option', { name: /Alice/ }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Remove Member', exact: true }).click();
		await page.getByRole('dialog').filter({ hasText: 'Revoke access for Alice?' }).getByRole('button', { name: 'Remove Member', exact: true }).click();
		await expect(view.locator('header')).toContainText('This member has left the space.');
		await expect(view.getByRole('textbox')).toHaveCount(0);
		await expect(view.getByRole('log')).toContainText('Hello Alice');
		await page.getByRole('button', { name: 'Contacts', exact: true }).click();
		await page.getByRole('button', { name: 'New Discussion', exact: true }).click();
		await page.getByRole('option', { name: /Advisor/ }).click();
		await page.keyboard.press('Enter');
		await expect(page.locator('.ash-bots-page')).toHaveAccessibleName('Advisor');
		await page.getByRole('button', { name: 'Pin', exact: true }).click();
		await expect(sessions.locator('[data-parent-section="pinned"]').getByRole('button', { name: 'Advisor', exact: true })).toBeVisible();
		await expect(sessions.getByRole('button', { name: 'Advisor', exact: true })).toHaveCount(1);
	});

	test('Discussions opens personal and workspace Bots directly without folders', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&sideThreads&inbox&botsInbox&customBotRows');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Discussions', exact: true }).click();
		const tree = page.locator('.ash-contacts-editor').getByRole('tree');
		await expect(tree.getByRole('treeitem')).toHaveCount(5);
		await page.getByRole('button', { name: 'Create Bot', exact: true }).click();
		await expect(page.getByRole('dialog', { name: 'Create Bot' })).toBeVisible();
		await page.keyboard.press('Escape');
		for (const name of ['project-helper', 'personal-helper']) {
			await page.locator('.ash-contacts-editor').getByRole('searchbox').fill('');
			await expect(tree.getByRole('treeitem')).toHaveCount(5);
			await page.getByRole('searchbox').fill(name);
			await expect(tree.getByRole('treeitem')).toHaveCount(1);
			const row = tree.getByRole('treeitem', { name, exact: true });
			await row.click();
			await expect(page.locator('.ash-bots-page')).toHaveAccessibleName(name);
			await expect(row).toHaveAttribute('aria-selected', 'true');
		}
	});

	for (const locale of ['en', 'zh-CN']) test(`Discussions opens directly to its keyboard-navigable tree (${locale})`, async () => {
		const { page, info } = browserTests;
		const chinese = locale === 'zh-CN';
		await page.goto(`/sessions.html?multiHost&sideThreads&inbox&botsInbox&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await page.locator('[data-action-id="sessions.open.discussions"] > .ash-sessions-activity-item').press('Enter');
		const sidebarPart = page.locator('[data-part="sidebar"]');
		const sessions = sidebarPart.locator('.ash-sessions-list:visible');
		const directory = page.locator('[data-part="editor"] .ash-contacts-editor');
		const tree = directory.getByRole('tree');
		const search = directory.getByRole('searchbox');
		await expect(sessions).toBeVisible();
		await expect(search).toBeFocused();
		const reviewer = tree.getByRole('treeitem', { name: chinese ? '审查员' : 'Reviewer', exact: true });
		const avatar = reviewer.locator('.ash-bot-avatar');
		await expect(avatar).toHaveCSS('content', '"🦉"', { pseudo: 'before' });
		await expect(avatar).toHaveAttribute('aria-hidden', 'true');
		await expect(avatar).toHaveCSS('width', '40px');
		await expect(reviewer).toHaveCSS('height', '64px');
		await page.screenshot({ path: info.outputPath(`contacts-${locale}.png`) });
		await search.fill(chinese ? '顾问' : 'Advisor');
		await search.press('ArrowDown');
		await expect(tree).toBeFocused();
		await tree.press('Alt+F1');
		await expect(page.locator('.ash-accessible-view-content')).toHaveValue(chinese ? /上、下方向键选择角色/ : /Up and Down Arrow to move between roles/);
		await page.keyboard.press('Escape');
		await expect(tree).toBeFocused();
		await tree.press('Enter');
		await expect(page.locator('[data-part="sessions"] .ash-bots-page')).toHaveAccessibleName(chinese ? '顾问' : 'Advisor');
		await search.fill('');
		await reviewer.click();
		await expect(reviewer).toHaveAttribute('aria-selected', 'true');
		await expect(page.locator('.ash-bots-page').getByRole('log')).toContainText('I reviewed the change.');
		const saved = sessions.getByRole('button', { name: /^Task from Host A(?:\.|$)/u });
		await expect(saved).toHaveCount(1);
		await expect(saved).toHaveAttribute('aria-current', 'page');
		await expect(sessions.getByRole('button', { name: chinese ? '审查员' : 'Reviewer', exact: true })).toHaveCount(0);
		await sessions.getByRole('button', { name: /^Task from Host B(?:\.|$)/u }).click();
		await expect(page.locator('.ash-bots-page')).toBeHidden();
		await saved.click();
		await expect(page.locator('.ash-bots-page').getByRole('log')).toContainText('I reviewed the change.');
		if (chinese) await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		await page.screenshot({ path: info.outputPath(`bots-tree-${locale}.png`) });
	});

	test('Code keeps the draft inside the session at minimum width beside Contacts', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1200, height: 800 });
		await page.goto('/sessions.html?multiHost&emptyEditorArea&botsInbox&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('[data-action-id="sessions.newSession"] button').click();
		await expect(page.locator('.ash-chat-input-part:visible')).toBeVisible();
		await page.getByRole('button', { name: 'Toggle Side Panel', exact: true }).click();
		const contacts = page.locator('.ash-empty-editor-group-add-tab:visible').getByRole('button', { name: 'Contacts', exact: true });
		await expect(contacts).toBeEnabled();
		await contacts.click();
		await expect(page.locator('.ash-contacts-editor')).toBeVisible();
		await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
		await page.setViewportSize({ width: 600, height: 800 });
		await expect(page.locator('.ash-contacts-editor')).toBeVisible();
		const sessions = page.locator('[data-part="sessions"]');
		await expect.poll(async () => (await sessions.boundingBox())!.width).toBe(300);
		const bounds = (await sessions.boundingBox())!;
		const composer = sessions.locator('.ash-chat-input-part:visible');
		await expect.poll(() => composer.evaluate(node => node.getBoundingClientRect().right)).toBeLessThanOrEqual(bounds.x + bounds.width);
	});

	test('Discussions opens Contacts from the Code side panel without replacing the active session', async () => {
		const { page, info } = browserTests;
		await page.goto('/sessions.html?multiHost&emptyEditorArea&botsInbox&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const toggle = page.getByRole('button', { name: '切换侧面板', exact: true });
		const card = page.locator('.ash-empty-editor-group-add-tab:visible').getByRole('button', { name: '通讯录', exact: true });
		await toggle.click();
		await expect(card).toHaveCount(0);
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await toggle.click();
		await expect(card).toBeEnabled();
		await page.screenshot({ path: info.outputPath('contacts-card.png') });
		await card.press('Enter');
		await expect(page.locator('.ash-contacts-editor').getByRole('searchbox')).toBeFocused();
		await expect(page.locator('.ash-sessions-list:visible').getByRole('button', { name: /^Task from Host A(?:\.|$)/u })).toHaveAttribute('aria-current', 'page');
		await page.getByRole('button', { name: '添加标签页', exact: true }).press('Enter');
		await page.getByRole('menuitem', { name: '通讯录', exact: true }).press('Enter');
		await expect(page.getByRole('tab', { name: '通讯录', exact: true })).toHaveCount(1);
	});

	test('Inbox marks a review reply read when its conversation opens', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&sideThreads&inbox&botsInbox');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const inbox = page.getByRole('button', { name: /^Inbox/ });
		const panel = page.getByRole('dialog', { name: 'Inbox', exact: true });
		await expect(inbox).toHaveAccessibleName('Inbox, sessions needing attention: 2');
		await inbox.press('Enter');
		const review = panel.getByRole('button', { name: /Follow-up chat/ });
		await expect(review).toBeVisible();
		await review.press('Enter');
		await expect(panel).toBeHidden();
		await expect(page.locator('.ash-sessions-chat-slot.active').getByRole('log')).toContainText('I reviewed the change.');
		await inbox.press('Enter');
		await expect(review).toHaveCount(0);
		await expect(panel.getByRole('button', { name: 'Task from Host B Needs your input' })).toBeVisible();
	});

	test('Inbox sorts and dismisses notifications from the sidebar popover', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&inbox&inboxActions&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const inbox = page.getByRole('button', { name: /^收件箱/u });
		const panel = page.getByRole('dialog', { name: '收件箱', exact: true });
		const menu = page.getByRole('menu');
		const sidebar = page.locator('[data-part="sidebar"]');
		await page.locator('[data-action-id="ash.sessions.toggleSidebar"] button').click();
		await expect(sidebar).toBeHidden();
		await new QuickAccess(page).runCommand('sessions.inboxNotifications.show');
		await expect(sidebar).toBeVisible();
		await expect(panel.getByRole('button').first()).toHaveAccessibleName('Task from Host B 等待你的输入');
		await page.keyboard.press('Escape');
		await page.mouse.move(800, 400);
		const idle = await inbox.evaluate(node => getComputedStyle(node).backgroundColor);
		await inbox.press('Shift+F10');
		await expect(menu).toBeVisible();
		const bounds = (await sidebar.boundingBox())!;
		expect((await menu.locator('..').boundingBox())!.x).toBeCloseTo(bounds.x + bounds.width + 4, 0);
		await expect(inbox).not.toHaveCSS('background-color', idle);
		await page.keyboard.press('Escape');
		await expect(inbox).toBeFocused();
		await expect(inbox).toHaveCSS('background-color', idle);
		await inbox.press('Shift+F10');
		await menu.getByText('按最近活动排序', { exact: true }).click();
		const unread = panel.getByRole('button', { name: 'Task from Host A 未读回复' });
		await expect(panel.getByRole('button').first()).toHaveAccessibleName('Task from Host A 未读回复');
		await unread.press('Shift+F10');
		await menu.getByText('关闭通知', { exact: true }).click();
		await expect(inbox).toHaveAccessibleName('收件箱，1 个会话需要关注');
		await expect(panel.getByRole('button')).toHaveCount(1);
		await page.keyboard.press('Escape');
		await inbox.press('Shift+F10');
		await menu.getByText('已关闭的通知', { exact: true }).click();
		const history = page.getByRole('dialog', { name: '已关闭的通知', exact: true });
		const item = history.getByRole('button', { name: 'Task from Host A 未读回复' });
		await expect(item).toBeFocused();
		await item.press('Enter');
		await expect(history).toBeHidden();
		await expect(page.locator('.ash-sessions-chat-slot.active form.ash-chat-input-container').getByRole('textbox')).toBeFocused();
	});

	test('Inbox applies hold and done to all notifications from the same Session', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&sideThreads&inbox&botsInbox');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const inbox = page.getByRole('button', { name: /^Inbox/ });
		const panel = page.getByRole('dialog', { name: 'Inbox', exact: true });
		const menu = page.getByRole('menu');
		const followUp = panel.getByRole('button', { name: 'Follow-up chat Unread reply' });
		await inbox.press('Enter');
		await expect(panel.getByRole('button')).toHaveCount(3);
		await followUp.press('Shift+F10');
		await expect(menu.getByRole('menuitem').first()).toBeFocused();
		await expect(menu.locator('.ash-menu-action-icon')).toHaveCount(0);
		await menu.getByText('Put Session on Hold', { exact: true }).click();
		await expect(panel.getByRole('button')).toHaveCount(1);
		await expect(inbox).toHaveAccessibleName('Inbox, sessions needing attention: 1');
		await page.keyboard.press('Escape');
		await inbox.press('Shift+F10');
		await menu.getByText('Sessions on Hold', { exact: true }).click();
		const held = page.getByRole('dialog', { name: 'Sessions on Hold', exact: true });
		await held.getByRole('button', { name: 'Task from Host A Unread reply' }).press('Shift+F10');
		await menu.getByText('Resume Session', { exact: true }).click();
		await expect(panel.getByRole('button')).toHaveCount(3);
		await followUp.press('Shift+F10');
		await menu.getByText('Mark Session Done', { exact: true }).click();
		await expect(panel.getByRole('button')).toHaveCount(1);
		await page.keyboard.press('Escape');
		await inbox.press('Shift+F10');
		await menu.getByText('Done Sessions', { exact: true }).click();
		const done = page.getByRole('dialog', { name: 'Done Sessions', exact: true });
		await expect(done.getByRole('button', { name: 'Task from Host A Unread reply' })).toBeFocused();
	});

	test('navigation context menus highlight their row and respect pointer and keyboard anchors', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?artifacts&locale=en');
		await page.locator('body[data-ready="true"]').waitFor();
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
		await page.goto('/sessions.html?catalog&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: '搜索', exact: true }).click({ button: 'right' });
		await page.getByRole('menuitem', { name: '自定义侧边栏…' }).click();
		const dialog = page.getByRole('dialog', { name: '自定义侧边栏', exact: true });
		await dialog.getByRole('button', { name: '代码', exact: true }).click();
		await expect(dialog.getByRole('button', { name: '讨论', exact: true })).toBeVisible();
		await expect(dialog.getByRole('button', { name: '恢复默认布局' })).toBeVisible();
	});

	test('Sessions titlebar reserves its dimensions and orders component actions', async function () {
		const { page } = browserTests;
		const titlebar = page.locator("[data-part='titlebar']");
		await expect(titlebar).toBeVisible();
		await expect(titlebar.getByRole('button', { name: 'Return to Workbench' })).toHaveCount(0);
		const chatTitle = titlebar.locator('.ash-sessions-titlebar-conversation-title');
		const chatActions = titlebar.getByRole('button', { name: 'More chat actions (New Chat)', exact: true });
		const rename = page.getByRole('menuitem', { name: 'Rename', exact: true });
		const input = titlebar.getByRole('textbox', { name: 'Session name', exact: true });
		await expect(chatTitle).toHaveText('New Chat');
		await expect(chatActions).toHaveAttribute('aria-haspopup', 'menu');
		await expectTitleHover(chatTitle, chatActions, 'Double-click to rename');
		await expect(titlebar.getByRole('button', { name: 'More Sessions Actions', exact: true })).toHaveCount(0);
		await chatActions.press('Enter');
		await expect(chatActions).toHaveAttribute('aria-expanded', 'true');
		await expect(rename).toBeVisible();
		await expect(page.getByRole('menuitem', { name: 'Share chat', exact: true })).toHaveCount(0);
		const popup = page.locator('.ash-context-view').filter({ has: rename });
		expect(Math.abs((await popup.boundingBox())!.x - (await chatActions.boundingBox())!.x)).toBeLessThanOrEqual(1);
		await expect(page.getByRole('menuitemcheckbox', { name: 'Resource protection', exact: true })).toHaveCount(0);
		await expect(page.getByRole('menuitem', { name: 'Open in new window', exact: true })).toHaveCount(0);
		await expect(page.getByRole('menuitem', { name: 'Set Working Directory…', exact: true })).toHaveCount(0);
		await expect(input).toBeHidden();
		await page.keyboard.press('Escape');
		await expect(chatActions).toBeFocused();
		await chatActions.press('Enter');
		await expect(rename.locator('.ash-menu-leading-slot [data-ash-icon-id="edit"]')).toBeVisible();
		await expect(rename).toHaveAttribute('aria-keyshortcuts', 'R');
		await page.keyboard.press('r');
		await expect(input).toBeFocused();
		await expectInlineInput(input);
		await expect(chatTitle).toBeHidden();
		await input.fill('Discarded title');
		await input.press('Escape');
		await expect(chatTitle).toHaveText('New Chat');
		await expect(chatActions).toBeFocused();
		await expect(chatActions).toHaveAttribute('aria-expanded', 'false');
		const titlebarActions = titlebar.getByRole('toolbar', { name: 'Title bar left actions', exact: true });
		await expect(titlebarActions).toBeVisible();
		const applicationMenuButton = titlebarActions.getByRole('menuitem', { name: 'Application menu', exact: true });
		await expect(applicationMenuButton).toBeVisible();
		await applicationMenuButton.click();
		const appMenu = page.locator('.ash-sessions-window .ash-context-view-menu:not([hidden]) > .ash-menu[aria-label="Application menu"]');
		await expect(appMenu).toBeVisible();
		await expect(appMenu).toHaveClass(/ash-menu-indicators-trailing/);
		await expectMenuSurface(appMenu.locator('xpath=..'));
		const fileItem = appMenu.getByRole('menuitem', { name: 'File', exact: true });
		await expect(fileItem).toHaveCSS('border-radius', '8px');
		await fileItem.click();
		const fileSubmenu = page.locator('.ash-sessions-window .ash-context-view-menu:not([hidden]) > .ash-menu[aria-label="File"]');
		await expect(fileSubmenu).toBeVisible();
		await expect(fileSubmenu).toHaveClass(/ash-menu-indicators-trailing/);
		await expectMenuSurface(fileSubmenu.locator('xpath=..'));
		const appMenuBox = (await appMenu.locator('xpath=..').boundingBox())!;
		const fileSubmenuBox = (await fileSubmenu.locator('xpath=..').boundingBox())!;
		const fileRowBox = (await fileItem.boundingBox())!;
		const firstSubmenuRowBox = (await fileSubmenu.locator(':scope > .ash-action-view-item > .ash-button').first().boundingBox())!;
		expect(fileSubmenuBox.x).toBeGreaterThanOrEqual(appMenuBox.x + appMenuBox.width - 0.5);
		expect(Math.abs(firstSubmenuRowBox.y - fileRowBox.y)).toBeLessThanOrEqual(1);
		expect(await fileItem.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
		await page.keyboard.press('Escape');
		await page.keyboard.press('Escape');
		await expect(appMenu).toHaveCount(0);
		const titlebarButtons = titlebarActions.locator('button');
		const expectedTitlebarActions = ['Application menu', 'Hide sidebar', 'Back', 'Forward'];
		await expect(titlebarButtons).toHaveCount(expectedTitlebarActions.length);
		await expect(titlebarActions).toHaveCSS('gap', '2px');
		for (const button of await titlebarButtons.all()) {
			await expect(button).toHaveCSS('border-radius', '8px');
		}
		const activityNavigation = page.locator('.ash-sessions-activity-content');
		await expect(titlebar.getByRole('navigation', { name: 'Chat and Code' })).toHaveCount(0);
		await expect(titlebar.getByRole('button', { name: 'New Chat', exact: true })).toHaveCount(0);
		await expect(activityNavigation.getByRole('button', { name: 'New Chat', exact: true })).toBeVisible();
		await expect(page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code' }).locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'code');
		await expect(page.locator('.ash-sessions-sidebar-tabs')).toHaveCount(0);
		const titlebarActionNames = await titlebarButtons.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')));
		expect(titlebarActionNames).toEqual(expectedTitlebarActions);
		await expect(titlebar).toHaveCSS('height', '44px');
		await expect(titlebar).toHaveCSS('border-bottom-width', '0px');
		await expect(titlebar.locator('.ash-workbench-part-content')).toHaveCSS('padding-left', '8px');
		const titlebarBounds = await titlebar.boundingBox();
		const buttonBounds = await titlebarButtons.evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().toJSON()));
		expect(buttonBounds.every((button, index) => button.right < titlebarBounds!.x + titlebarBounds!.width / 2 && (index === 0 || button.left > buttonBounds[index - 1].left))).toBe(true);
		const sidebar = page.locator('[data-part="sidebar"]');
		const mode = titlebar.locator('.ash-window-mode-control');
		let sidebarWidth = (await sidebar.boundingBox())!.width;
		expect(sidebarWidth).toBe(280);
		for (const delta of [0, -110, -50, 120]) {
			if (delta) {
				const sash = sidebar.locator('xpath=../../..').locator(':scope > .ash-sash').first();
				const bounds = (await sash.boundingBox())!;
				const x = bounds.x + bounds.width / 2;
				const y = bounds.y + 100;
				await page.mouse.move(x, y);
				await page.mouse.down();
				await page.mouse.move(x + delta, y, { steps: 5 });
				await page.mouse.up();
			}
			// The browser sidebar's 270px minimum can leave more than the titlebar's 8px gap.
			sidebarWidth = Math.max(270, sidebarWidth + delta);
			await expect.poll(async () => (await sidebar.boundingBox())!.width).toBeCloseTo(sidebarWidth, 1);
			const modeBounds = (await mode.boundingBox())!;
			const sidebarBounds = (await sidebar.boundingBox())!;
			expect(sidebarBounds.x + sidebarBounds.width - modeBounds.x - modeBounds.width).toBeCloseTo(9, 1);
			if (delta < 0) {
				expect(sidebarWidth).toBe(270);
				const lastActionBounds = (await titlebarButtons.last().boundingBox())!;
				expect(modeBounds.x - lastActionBounds.x - lastActionBounds.width).toBeGreaterThanOrEqual(8);
			}
		}
	});

	test('the session activity bar toggle survives switching workspaces during the settings read', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		const bar = page.getByRole('toolbar', { name: 'Session Activity Bar', exact: true });
		await expect(bar).toBeHidden();
		const settings = await page.evaluateHandle(() => window.ashSessionsIntegration.multiHost!.pauseNextUserSettingsRead());
		try {
			await new QuickAccess(page).runCommand('ash.sessions.toggleSessionActivityBar');
			await expect.poll(() => settings.evaluate(read => read.paused)).toBe(true);
			await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host B'));
		} finally {
			await settings.evaluate(read => read.resume());
			await settings.dispose();
		}
		await expect(bar).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await expect(bar).toBeVisible();
		await expect(page.locator('.ash-notification-error')).toHaveCount(0);
	});

	test('the floating session activity bar follows the pointer without capture and stays near the bottom on resize', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.showSessionActivityBar', true));
		const grip = page.locator('.ash-session-activity-grip');
		const strip = page.locator('.ash-session-activity-strip');
		const host = page.locator('.ash-sessions-chat-view');
		await expect(grip).toBeVisible();
		await expect(grip).toHaveCSS('cursor', 'grab');
		const top = () => strip.evaluate(element => element.getBoundingClientRect().top);
		const clearance = async () => await host.evaluate(element => element.getBoundingClientRect().bottom)
			- await strip.evaluate(element => element.getBoundingClientRect().bottom);
		await expect.poll(async () => await top() - await host.evaluate(element => element.getBoundingClientRect().top)).toBe(4);
		const start = await top();
		// A host can decline pointer capture even when the pointer is still down.
		await grip.evaluate(element => { element.setPointerCapture = () => { }; });
		await grip.hover();
		await page.mouse.down();
		await page.mouse.move(600, 715, { steps: 8 });
		await page.mouse.up();
		await expect.poll(top).toBeGreaterThan(start + 100);
		await expect.poll(clearance).toBe(30);
		const notifications = page.locator('.ash-feedback-host');
		await expect.poll(async () => await notifications.evaluate(element => element.getBoundingClientRect().right)
			- await strip.evaluate(element => element.getBoundingClientRect().left)).toBeLessThanOrEqual(-12);
		await page.setViewportSize({ width: 1280, height: 900 });
		await expect.poll(clearance).toBe(30);
		await grip.dblclick();
		await expect.poll(top).toBe(start);
	});

	test('right-aligned notifications follow the visible session activity strip width', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const strip = page.locator('.ash-session-activity-strip');
		const feedback = page.locator('.ash-feedback-host');
		const center = page.locator('.ash-notifications-center');
		await new QuickAccess(page).runCommand('notifications.showList');
		await expect(center).toBeVisible();
		await expect(strip).toBeHidden();
		await expect(feedback).toHaveCSS('right', '12px');
		await expect(center).toHaveCSS('right', '12px');

		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.showSessionActivityBar', true));
		await expect(strip).toBeVisible();
		await expect(feedback).toHaveCSS('right', '46px');
		// A wider toolbar must reserve its own width, including both inline margins.
		await strip.evaluate(element => { element.style.width = '40px'; });
		await expect(feedback).toHaveCSS('right', '56px');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.sessionActivityBar.fixedColumn', true));
		await expect(page.locator('.ash-session-activity-column .ash-session-activity-strip')).toBeVisible();
		await page.setViewportSize({ width: 400, height: 600 });
		await expect(center).toHaveCSS('right', '56px');
		await expect(center).toHaveCSS('left', '12px');

		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.showSessionActivityBar', false));
		await expect(feedback).toHaveCSS('right', '12px');
		await expect(center).toHaveCSS('right', '12px');
	});

	test('the session activity bar settings on the Code page sync with the position menu before sending a message', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('[data-action-id="sessions.newSession"] button').click();
		const bar = page.getByRole('toolbar', { name: 'Session Activity Bar', exact: true });
		await expect(bar).toBeHidden();
		await page.getByRole('button', { name: 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
		const settings = page.locator('.ash-sessions-settings');
		const navigation = sessionsSettingsNavigation(settings);
		await navigation.getByRole('button', { name: 'Appearance', exact: true }).click();
		const row = settings.locator('[data-settings-item-id="sessions.showSessionActivityBar"]');
		await expect(row).toHaveCount(0);
		await navigation.getByRole('button', { name: 'Code', exact: true }).click();
		await expect(settings.getByRole('heading', { name: 'Code', level: 1, exact: true })).toBeVisible();
		await row.locator('.ash-switch-track').click();
		await expect(row.getByRole('switch')).toBeChecked();
		const positions = settings.locator('[data-settings-item-id="sessions.sessionActivityBar.fixedColumn"]');
		const dock = positions.getByRole('button', { name: 'Docked', exact: true });
		const float = positions.getByRole('button', { name: 'Floating', exact: true });
		await expect(float).toHaveAttribute('aria-pressed', 'true');
		await dock.click();
		await expect(dock).toHaveAttribute('aria-pressed', 'true');
		await sessionsSettingsCloseButton(settings).click();
		await expect(page.locator('.ash-session-activity-column .ash-menu-activity-bar')).toBeVisible();
		const position = page.getByRole('menuitem', { name: 'Position', exact: true });
		const docked = page.getByRole('menuitemcheckbox', { name: 'Docked', exact: true });
		const floating = page.getByRole('menuitemcheckbox', { name: 'Floating', exact: true });
		const files = bar.locator('[data-action-id="ash.sessions.toggleFiles"] button');
		await files.press('Shift+F10');
		await position.press('ArrowRight');
		await expect(docked).toBeChecked();
		await floating.click();
		await expect(bar).toBeVisible();
		await expect(files).toBeVisible();
		await bar.locator('[data-action-id="ash.sessions.toggleChanges"] button').click();
		await expect(page.locator('[data-part="editor"]')).toBeVisible();
		await expect(bar).toBeVisible();
		const grip = page.locator('.ash-session-activity-grip');
		const start = await grip.evaluate(element => element.getBoundingClientRect().top);
		await grip.hover();
		await page.mouse.down();
		await page.mouse.move(600, start + 95);
		await page.mouse.up();
		await expect.poll(() => grip.evaluate(element => element.getBoundingClientRect().top)).toBeGreaterThan(start + 50);
		await grip.dblclick();
		await expect.poll(() => grip.evaluate(element => element.getBoundingClientRect().top)).toBe(start);
		await grip.click({ button: 'right' });
		await position.press('ArrowRight');
		await expect(floating).toBeChecked();
		await docked.click();
		await expect(grip).toBeHidden();
		await page.setViewportSize({ width: 1440, height: 900 });
		const column = page.locator('.ash-session-activity-column');
		await expect.poll(() => column.evaluate(element => element.getBoundingClientRect().right)).toBe(1440);
		await expect(column).toHaveCSS('width', '34px');
		const editor = page.locator('[data-part="editor"]');
		await expect.poll(async () => await editor.evaluate(element => element.getBoundingClientRect().right)
			- await column.evaluate(element => element.getBoundingClientRect().left)).toBeLessThanOrEqual(0);
		await files.click();
		await expect(files).toHaveAttribute('aria-pressed', 'true');
		await files.press('Shift+F10');
		await position.press('ArrowRight');
		await expect(docked).toBeChecked();
		await floating.click();
		await expect(grip).toBeVisible();
		await page.getByRole('button', { name: 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
		await navigation.getByRole('button', { name: 'Code', exact: true }).click();
		await expect(float).toHaveAttribute('aria-pressed', 'true');
	});

	for (const locale of ['en', 'zh-CN']) test(`the session activity bar moves Code tools beside the conversation in ${locale}`, async () => {
		const { page } = browserTests;
		const chinese = locale === 'zh-CN';
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/sessions.html?multiHost&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();

		const titlebar = page.locator('[data-part="titlebar"]');
		const conversation = page.locator('[data-part="sessions"]');
		const grid = conversation.locator('.ash-sessions-chat-grid');
		const bar = conversation.getByRole('toolbar', { name: chinese ? '会话活动栏' : 'Session Activity Bar', exact: true });
		const filesSelector = '[data-action-id="ash.sessions.toggleFiles"] button';
		const changesSelector = '[data-action-id="ash.sessions.toggleChanges"] button';
		const width = (locator: Locator) => locator.evaluate(element => element.getBoundingClientRect().width);
		await expect(titlebar.locator(filesSelector)).toHaveCount(0);
		await expect(bar).toHaveCount(0);
		const originalWidth = await width(grid);

		await new QuickAccess(page).runCommand('ash.sessions.toggleSessionActivityBar');
		await expect(bar).toBeVisible();
		await expect(bar).toHaveAttribute('aria-orientation', 'vertical');
		await expect(titlebar.locator(filesSelector)).toHaveCount(0);
		await expect(titlebar.locator(changesSelector)).toHaveCount(0);
		await expect.poll(async () => originalWidth - await width(grid)).toBe(34);
		await expect(conversation.locator('.ash-session-activity-strip')).toHaveCSS('width', '30px');
		const files = bar.locator(filesSelector);
		const changes = bar.locator(changesSelector);
		await expect(files).toHaveCSS('width', '24px');
		await changes.focus();
		await changes.press('ArrowDown');
		await expect(files).toBeFocused();
		await files.press('Alt+F1');
		await expect(page.locator('.ash-accessible-view-content')).toHaveValue(chinese ? /按 Tab 进入会话活动栏/u : /Use Tab to reach the Session Activity Bar/u);
		await page.keyboard.press('Escape');
		await expect(files).toBeFocused();
		await files.press('Enter');
		await expect(page.locator('[data-part="editor"]')).toBeVisible();
		await expect(files).toHaveAttribute('aria-pressed', 'true');
		if (chinese) {
			await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
			await expect(files).toHaveCSS('border-top-color', 'rgb(255, 255, 255)');
		}
		await files.press('Shift+F10');
		const toggle = page.getByRole('menuitem', { name: chinese ? '切换会话活动栏' : 'Toggle Session Activity Bar', exact: true });
		await expect(toggle).toBeVisible();
		await toggle.press('Escape');
		await expect(files).toBeFocused();
		await files.press('Shift+F10');
		await toggle.click();
		await expect(bar).toHaveCount(0);
		await expect(titlebar.locator(filesSelector)).toHaveCount(0);
		await expect(conversation.locator('.ash-sessions-chat-slot.active form.ash-chat-input-container').getByRole('textbox')).toBeFocused();
	});

	test('Agent Window file tree find opens above the tree and restores focus on Escape', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost&threadWorkspace&treeSearch');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
		const editor = page.locator('[data-part="editor"]');
		const tree = editor.getByRole('tree', { name: 'Workspace files' });
		await expect(tree).toContainText('fixture.md');
		await tree.press('Control+f');
		const find = editor.getByRole('searchbox', { name: 'Find files in Explorer' });
		await expect(find).toBeFocused();
		await expect(find.locator('..')).toHaveClass(/ash-input-box-filter/);
		await page.screenshot({ path: browserTests.info.outputPath('tree-search.png') });
		await find.fill('fixture');
		await expect(tree).not.toContainText('readme.md');
		await find.press('Escape');
		await expect(tree).toContainText('readme.md');
		await expect(find).toBeHidden();
		await expect(tree).toBeFocused();
	});

	test('Design comments support free canvas positions and frame selections', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		await canvas.getByRole('button', { name: 'Desktop', exact: true }).click();
		const comment = page.locator('.ash-artifact-editor-header:visible').getByRole('button', { name: 'Comment', exact: true });
		const panel = page.getByRole('dialog', { name: 'Comments', exact: true });
		await comment.click();
		await expect(comment).toHaveAttribute('aria-pressed', 'true');
		const surface = canvas.locator('.ash-canvas-viewport');
		await expect(surface).toHaveClass(/ash-comment-review/);
		await expect(surface).toHaveCSS('cursor', /url\(/);
		await expect(comment.locator('.ash-icon-shape-comment-filled')).toBeVisible();
		await expect(surface).toHaveCSS('outline-style', 'solid');
		await page.keyboard.press('Enter');
		const input = panel.getByRole('textbox', { name: 'Comment text' });
		await expect(input).toBeVisible();
		await input.fill('Keep this frame');
		await input.press('Enter');
		await expect(canvas.getByRole('button', { name: /^Shape comments/ })).toHaveCount(1);
		await surface.click({ position: { x: 10, y: 10 } });
		await input.fill('Center here');
		await input.press('Enter');
		const marker = canvas.getByRole('button', { name: /^Comments at/ });
		await expect(marker).toBeVisible();
		await marker.click();
		await expect(panel).toContainText('Center here');
		await page.keyboard.press('Escape');
		await page.keyboard.press('Escape');
		await expect(comment).toHaveAttribute('aria-pressed', 'false');
		await expect(surface).not.toHaveClass(/ash-comment-review/);
	});

	test('Design frame choices stay centered above the toolbar and create a fitted frame from the keyboard', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const choices = canvas.locator('.ash-design-frame-choices');
		const desktop = choices.getByRole('button', { name: 'Desktop' });
		const phone = choices.getByRole('button', { name: 'Phone' });
		await expect(choices.getByRole('button')).toHaveCount(4);
		await desktop.hover();
		await expect(desktop.locator('.ash-icon-add-large')).toBeVisible();
		await canvas.screenshot({ path: info.outputPath('design-first-frame.png') });
		const bounds = (await choices.boundingBox())!;
		const viewport = (await canvas.boundingBox())!;
		expect(bounds.x + bounds.width / 2).toBeCloseTo(viewport.x + viewport.width / 2, 0);
		await canvas.press('+');
		await canvas.press('ArrowRight');
		expect(await choices.boundingBox()).toEqual(bounds);
		await page.mouse.move(0, 0);
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await page.setViewportSize({ width: 760, height: 600 });
		await canvas.press('Tab');
		await expect(desktop).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(phone).toBeFocused();
		const size = page.getByRole('tooltip');
		await expect(size).toHaveText('390 × 844 px');
		const hint = (await canvas.locator('.ash-design-start p').boundingBox())!;
		expect((await size.boundingBox())!.y).toBeGreaterThanOrEqual(hint.y + hint.height);
		const letter = (await choices.getByRole('button', { name: 'Letter' }).boundingBox())!;
		const toolbar = canvas.locator('.ash-floating-toolbar');
		expect(letter.y).toBeGreaterThan((await phone.boundingBox())!.y);
		expect(letter.y + letter.height).toBeLessThan((await toolbar.boundingBox())!.y);
		await expect(toolbar.getByRole('button', { name: 'More Actions', exact: true })).toHaveCount(1);
		await expect(toolbar.getByRole('button', { name: 'Select (V)', exact: true })).toBeVisible();
		expect(await toolbar.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
		await canvas.screenshot({ path: info.outputPath('design-first-frame-narrow.png') });
		await page.keyboard.press('Enter');
		await expect(choices).toBeHidden();
		await expect(canvas).toBeFocused();
		const frame = canvas.locator('.ash-canvas-world svg[data-shape-id]');
		await expect(frame).toHaveAttribute('width', '390');
		await expect(frame).toHaveAttribute('height', '844');
		const placed = (await frame.boundingBox())!;
		const narrow = (await canvas.boundingBox())!;
		expect(placed.x + placed.width / 2).toBeCloseTo(narrow.x + narrow.width / 2, 0);
		expect(placed.y).toBeGreaterThanOrEqual(narrow.y);
		expect(placed.y + placed.height).toBeLessThan((await toolbar.boundingBox())!.y);
		await canvas.screenshot({ path: info.outputPath('design-first-frame-created.png') });
	});

	test('Design frame choices have Chinese labels and remain usable in a short high-contrast window', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1560, height: 900 });
		await page.goto('/sessions.html?multiHost&locale=zh-CN');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
		const canvas = page.getByRole('region', { name: '设计画布' });
		const choices = canvas.getByRole('group', { name: '选择首个画板的尺寸。' });
		await expect(choices.locator('.ash-button-label')).toHaveText(['桌面端', '手机', '正方形', '美式信纸']);
		await canvas.screenshot({ path: info.outputPath('design-first-frame-zh.png') });
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		await page.setViewportSize({ width: 900, height: 400 });
		const square = choices.getByRole('button', { name: '正方形' });
		await expect(square).toHaveAccessibleDescription('1080 × 1080 px');
		await expect(square).toBeInViewport({ ratio: 1 });
		await canvas.screenshot({ path: info.outputPath('design-first-frame-compact.png') });
		await square.click();
		await expect(choices).toBeHidden();
		await expect(canvas.locator('.ash-canvas-world svg[data-shape-id]')).toHaveAttribute('viewBox', '0 0 1080 1080');
	});

	async function chooseSlidesView(page: Page, label: string) {
		await page.locator('.ash-artifact-editor-header').getByRole('button', { name: 'View', exact: true }).click();
		const menu = page.locator('.ash-slides-view-menu');
		await menu.getByText(label, { exact: true }).click();
		await expect(menu).toBeHidden();
	}

	test('Slides starts with four previews and offers six layouts until the first edit', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const choices = canvas.getByRole('group', { name: 'Choose a first slide.' });
		const cards = choices.getByRole('button');
		await expect(cards).toHaveCount(4);
		await expect(choices.locator('.ash-button-label')).toHaveText(['Title', 'Bullets', 'Image + caption', 'Blank']);
		const add = page.getByRole('button', { name: 'Add slide', exact: true });
		await expect(add).toBeHidden();
		await expect(canvas.getByRole('button', { name: 'Ask Ash' })).toBeVisible();
		await cards.first().hover();
		await expect(cards.first().locator('.ash-icon-add-large')).toBeVisible();
		const bounds = (await canvas.boundingBox())!;
		const row = (await choices.boundingBox())!;
		expect(row.x + row.width / 2).toBeCloseTo(bounds.x + bounds.width / 2, 0);
		expect((await cards.last().boundingBox())!.y).toBeCloseTo((await cards.first().boundingBox())!.y, 0);
		await canvas.screenshot({ path: info.outputPath('slides-empty.png') });
		await canvas.press('Tab');
		await expect(cards.first()).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(choices).toBeHidden();
		await expect(add).toBeVisible();
		const strip = canvas.getByRole('group', { name: 'Slide layout' });
		const text = canvas.getByRole('textbox', { name: 'Edit text' });
		await expect(strip.getByRole('button')).toHaveCount(6);
		await expect(text).toBeFocused();
		expect(await page.evaluate(() => document.getSelection()?.toString())).toBe('Presentation title');
		await canvas.screenshot({ path: info.outputPath('slides-title.png') });
		await strip.getByRole('button', { name: 'Bullets' }).click();
		await expect(text).toBeFocused();
		await expect(text).toHaveText('Heading');
		await page.keyboard.type('Next steps');
		await expect(strip).toBeHidden();
		await expect(text).toHaveText('Next steps');
		await expect(canvas.getByRole('navigation', { name: 'Slide thumbnails' })).toBeHidden();
		await page.keyboard.press('ControlOrMeta+z');
		await page.keyboard.press('ControlOrMeta+z');
		await expect(choices).toBeVisible();
		await expect(canvas).toBeFocused();
		await page.keyboard.press('ControlOrMeta+Shift+z');
		await expect(choices).toBeHidden();
		await page.keyboard.press('ControlOrMeta+z');
		await expect(choices).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await page.setViewportSize({ width: 760, height: 560 });
		await expect(cards.last()).toBeInViewport({ ratio: 1 });
		expect((await cards.last().boundingBox())!.y).toBeGreaterThan((await cards.first().boundingBox())!.y);
		await canvas.screenshot({ path: info.outputPath('slides-empty-dark.png') });
		await cards.nth(2).click();
		await expect(text).toBeFocused();
		await expect(text).toHaveText('Caption for the image.');
		await expect(strip.getByRole('button', { name: 'Image + caption', pressed: true })).toBeInViewport({ ratio: 1 });
		// Chromium rounds the intersection of the scaled SVG foreignObject to fractional pixels.
		await expect(canvas.getByRole('button', { name: 'Import image' })).toBeInViewport({ ratio: 0.999999 });
		await canvas.screenshot({ path: info.outputPath('slides-image-dark.png') });
	});

	test('Slides centers each new slide above six layouts and respects hiding thumbnails across edits and resizing', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1840, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const header = page.locator('.ash-artifact-editor-header');
		const add = header.getByRole('button', { name: 'Add slide', exact: true });
		const strip = canvas.getByRole('group', { name: 'Slide layout' });
		const slide = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
		const rail = canvas.getByRole('navigation', { name: 'Slide thumbnails' });
		const marks = canvas.locator('.ash-index-rail-marks > span');
		await canvas.getByRole('button', { name: 'Title', exact: true }).click();
		await expect(rail).toBeVisible();
		await page.keyboard.type('Roadmap');
		await chooseSlidesView(page, 'Slide thumbnails');
		await add.click();
		await expect(rail).toBeHidden();
		await expect(header.getByRole('combobox', { name: 'Pages' })).toHaveCount(0);
		await expect(marks).toHaveCount(2);
		await expect(marks.last()).toHaveClass('active');
		await expect(strip.locator('.ash-button-label')).toHaveText(['Title', 'Title + body', 'Bullets', 'Two columns', 'Image + caption', 'Blank']);
		await expect(strip).toBeInViewport({ ratio: 1 });
		const bounds = (await slide.boundingBox())!;
		const row = (await strip.boundingBox())!;
		expect(row.y).toBeGreaterThanOrEqual(bounds.y + bounds.height);
		const top = (await header.boundingBox())!;
		const bottom = (await canvas.boundingBox())!;
		const center = bottom.x + bottom.width / 2;
		expect(bounds.x + bounds.width / 2).toBeCloseTo(center, 0);
		expect(row.x + row.width / 2).toBeCloseTo(center, 0);
		const clip = { x: bottom.x, y: top.y, width: bottom.width, height: bottom.y + bottom.height - top.y };
		await page.screenshot({ clip, path: info.outputPath('slides-add.png') });
		await strip.getByRole('button', { name: 'Two columns' }).click();
		await expect(strip.getByRole('button', { name: 'Two columns', pressed: true })).toBeVisible();
		await expect(canvas.getByRole('textbox', { name: 'Edit text' })).toBeFocused();
		expect(await page.evaluate(() => document.getSelection()?.toString())).toBe('Heading');
		await page.screenshot({ clip, path: info.outputPath('slides-add-layouts.png') });
		await page.keyboard.type('Milestones');
		await expect(strip).toBeHidden();
		await expect(rail).toBeHidden();
		await expect.poll(async () => {
			const rect = (await slide.boundingBox())!;
			return rect.x + rect.width / 2;
		}).toBeCloseTo(center, 0);
		await page.screenshot({ clip, path: info.outputPath('slides-centered.png') });
		await add.click();
		await expect(strip.getByRole('button')).toHaveCount(6);
		await canvas.locator('.ash-canvas-viewport').dispatchEvent('wheel', { deltaMode: 1, deltaY: -1 });
		await expect(strip).toBeHidden();
		await expect(marks.nth(1)).toHaveClass('active');
		await expect(slide).toContainText('Milestones');
		await canvas.getByRole('button', { name: 'Previous page' }).click();
		await expect(slide).toContainText('Roadmap');
		await canvas.getByRole('button', { name: 'Next page' }).click();
		await expect(slide).toContainText('Milestones');
		await page.setViewportSize({ width: 1080, height: 600 });
		await add.click();
		await expect(marks.last()).toBeVisible();
		await expect(strip.getByRole('button')).toHaveCount(6);
		await strip.getByRole('button', { name: 'Image + caption' }).click();
		await expect(strip.getByRole('button', { name: 'Image + caption', pressed: true })).toBeInViewport({ ratio: 1 });
		await canvas.screenshot({ path: info.outputPath('slides-add-narrow.png') });
		await strip.getByRole('button', { name: 'Blank', exact: true }).click();
		await expect(strip).toBeHidden();
		await page.setViewportSize({ width: 1840, height: 900 });
		await expect(marks).toHaveCount(4);
		await expect(marks.last()).toHaveClass('active');
		await expect(rail).toBeHidden();
		await expect(marks.last()).toBeVisible();
	});

	test('Slides header switches views, notes, rulers and zoom without changing the active page', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1780, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const header = page.locator('.ash-editor-group-header .ash-artifact-editor-header');
		await expect(header.locator('.ash-toolbar')).toHaveCount(1);
		await expect(header.locator('.ash-floating-toolbar')).toHaveCount(0);
		await expect(canvas.locator('.ash-floating-toolbar')).toHaveCount(1);
		const view = header.getByRole('button', { name: 'View', exact: true });
		const add = header.getByRole('button', { name: 'Add slide', exact: true });
		const handle = canvas.locator('.ash-index-rail summary');
		const marks = handle.locator('.ash-index-rail-marks > span');
		const rail = canvas.locator('.ash-slide-thumbnails');
		const items = rail.locator('.ash-slide-thumbnail');
		const slide = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
		const menu = page.locator('.ash-slides-view-menu');
		const choose = (label: string) => chooseSlidesView(page, label);
		await page.getByRole('button', { name: 'Blank', exact: true }).click();
		await expect(rail).toBeVisible();
		await expect(handle).toBeHidden();
		await canvas.press('r');
		await canvas.locator('.ash-canvas-viewport').click();
		await add.click();
		await canvas.getByRole('button', { name: 'Table' }).click();
		await add.click();
		await items.first().click();
		await view.click();
		await expect(menu).toBeVisible();
		await expect(menu.getByText('One slide')).toBeVisible();
		await expect(menu.getByRole('menuitemcheckbox', { name: 'Slide thumbnails' })).toHaveAttribute('aria-checked', 'true');
		const top = (await header.boundingBox())!;
		const area = (await canvas.boundingBox())!;
		expect(top.y + top.height).toBeLessThanOrEqual(area.y);
		await page.screenshot({ path: info.outputPath('slides-view.png') });
		await menu.getByText('Grid', { exact: true }).click();
		await expect(slide).toBeHidden();
		await expect(items).toHaveCount(3);
		await view.click();
		await expect(menu.getByRole('menuitemcheckbox', { name: 'Slide thumbnails' })).toBeDisabled();
		await page.keyboard.press('Escape');
		expect((await items.first().boundingBox())!.y).toBeGreaterThan(top.y + top.height);
		await items.first().press('ArrowRight');
		await expect(items.nth(1)).toBeFocused();
		await expect(items.nth(1)).toHaveAttribute('aria-current', 'page');
		await expect(slide).toBeHidden();
		await items.nth(1).click();
		await expect(slide).toBeVisible();
		await expect(items.nth(1)).toHaveAttribute('aria-current', 'page');
		const secondId = (await slide.getAttribute('data-shape-id'))!;
		await choose('Slide thumbnails');
		await expect(handle).toBeVisible();
		await expect(marks.nth(1)).toHaveClass('active');
		await expect(rail).toBeHidden();
		const pages = header.getByRole('combobox', { name: 'Pages' });
		await expect(pages).toHaveCount(0);
		await canvas.getByRole('button', { name: 'Previous page' }).click();
		await expect(slide).not.toHaveAttribute('data-shape-id', secondId);
		await expect(marks.first()).toHaveClass('active');
		await handle.click();
		await items.nth(1).click();
		await expect(slide).toHaveAttribute('data-shape-id', secondId);
		await expect(marks.nth(1)).toHaveClass('active');
		await choose('Grid');
		await expect(handle).toBeHidden();
		await expect(pages).toHaveCount(0);
		await expect(items.nth(1)).toHaveAttribute('aria-current', 'page');
		await items.first().click();
		await expect(handle).toBeVisible();
		await expect(marks.first()).toHaveClass('active');
		await canvas.getByRole('button', { name: 'Next page' }).click();
		await expect(slide).toHaveAttribute('data-shape-id', secondId);
		await expect(marks.nth(1)).toHaveClass('active');
		await choose('Slide thumbnails');
		await expect(pages).toHaveCount(0);
		await expect(handle).toBeHidden();
		await expect(rail).toBeVisible();
		await choose('Speaker notes');
		const notes = canvas.getByRole('textbox', { name: 'Speaker notes' });
		await notes.fill('Discuss the table');
		await items.first().click();
		await expect(notes).toHaveValue('');
		await items.nth(1).click();
		await expect(notes).toHaveValue('Discuss the table');
		await choose('Rulers');
		await expect(canvas.locator('.ash-slide-rulers text').first()).toBeVisible();
		const fit = (await slide.boundingBox())!.width;
		await view.click();
		await menu.getByRole('button', { name: 'Zoom in' }).click();
		await expect(menu).toBeVisible();
		await expect.poll(async () => (await slide.boundingBox())!.width).toBeGreaterThan(fit);
		await menu.getByText('100%', { exact: true }).click();
		await expect.poll(async () => (await slide.boundingBox())!.width).toBeCloseTo(1280, 0);
		await choose('Fit the slide');
		await expect.poll(async () => (await slide.boundingBox())!.width).toBeCloseTo(fit, 0);
		await canvas.press('Shift+Digit0');
		await expect.poll(async () => (await slide.boundingBox())!.width).toBeCloseTo(1280, 0);
		await canvas.press('ControlOrMeta+Equal');
		await expect.poll(async () => (await slide.boundingBox())!.width).toBeCloseTo(1408, 0);
		await canvas.press('ControlOrMeta+Minus');
		await expect.poll(async () => (await slide.boundingBox())!.width).toBeCloseTo(1280, 0);
		await canvas.press('ControlOrMeta+Shift+Equal');
		await expect.poll(async () => (await slide.boundingBox())!.width).toBeCloseTo(1408, 0);
		await canvas.press('ControlOrMeta+Digit0');
		await expect.poll(async () => (await slide.boundingBox())!.width).toBeCloseTo(fit, 0);
		await expect(items.nth(1)).toHaveAttribute('aria-current', 'page');
	});

	test('Slides highlights only the zoom control under the pointer or keyboard focus', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		await page.getByRole('button', { name: 'Blank', exact: true }).click();
		await page.locator('.ash-artifact-editor-header').getByRole('button', { name: 'View', exact: true }).click();
		const row = page.locator('.ash-slides-zoom');
		const caption = row.getByText('Zoom', { exact: true });
		const controls = row.getByRole('toolbar', { name: 'Zoom' });
		const value = controls.locator('[aria-live]');
		const zoomIn = controls.getByRole('button', { name: 'Zoom in' });
		const zoomOut = controls.getByRole('button', { name: 'Zoom out' });
		// The desktop bundle can load the shared menu styles after Slides.
		await page.addStyleTag({ path: 'src/ash/base/browser/ui/menu/menu.css' });
		const labelBox = (await caption.boundingBox())!;
		for (const part of [zoomOut, value, zoomIn]) {
			const box = (await part.boundingBox())!;
			expect(box.y + box.height / 2).toBeCloseTo(labelBox.y + labelBox.height / 2, 0);
		}
		const modifier = process.platform === 'darwin' ? '⌘' : 'Ctrl+';
		const highlighted = () => row.locator('button').evaluateAll(buttons => buttons
			.filter(button => getComputedStyle(button).backgroundColor !== 'rgba(0, 0, 0, 0)')
			.map(button => button.getAttribute('aria-label')));
		for (const [button, symbol] of [[zoomOut, '-'], [zoomIn, '+']] as const) {
			await button.hover();
			const bounds = (await button.boundingBox())!;
			expect(bounds).toMatchObject({ width: 28, height: 24 });
			await expect(button).toHaveCSS('border-radius', '8px');
			const icon = (await button.locator('.ash-icon').boundingBox())!;
			expect(icon.x + icon.width / 2).toBeCloseTo(bounds.x + bounds.width / 2);
			expect(icon.y + icon.height / 2).toBeCloseTo(bounds.y + bounds.height / 2);
			const label = (await button.getAttribute('aria-label'))!;
			await expect.poll(highlighted).toEqual([label]);
			const tooltip = page.getByRole('tooltip');
			await expect(tooltip).toContainText(label);
			await expect(tooltip.locator('kbd')).toHaveText(modifier + symbol);
		}
		const fit = parseInt(await value.innerText(), 10);
		await zoomIn.click();
		await expect(value).toHaveText(`${fit + 10}%`);
		await expect(row.getByRole('menuitem')).toHaveCount(0);
		await expect(row.getByRole('button')).toHaveCount(2);
		for (const [text, key] of [[caption, 'Enter'], [value, 'Space']] as const) {
			await text.hover();
			await expect.poll(highlighted).toEqual([]);
			await expect(text).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await text.click();
			await expect(text).not.toBeFocused();
			await page.keyboard.press(key);
			await expect(value).toHaveText(`${fit + 10}%`);
		}
		await zoomIn.hover();
		await page.keyboard.press('Tab');
		await expect(zoomOut).toBeFocused();
		await expect.poll(highlighted).toEqual(['Zoom out']);
		const initial = parseInt(await value.innerText(), 10);
		await page.keyboard.press('Enter');
		await expect(value).toHaveText(`${initial - 10}%`);
		await page.keyboard.press('Tab');
		await expect(zoomIn).toBeFocused();
		await page.keyboard.press('Space');
		await expect(value).toHaveText(`${initial}%`);
		await page.keyboard.press('ArrowUp');
		await page.keyboard.press('ArrowDown');
		await expect(zoomOut).toBeFocused();
		await page.keyboard.press('ArrowRight');
		await expect(zoomIn).toBeFocused();
		await expect(value).toHaveText(`${initial}%`);
	});

	async function openSlidesForResize(page: Page, windowWidth: number) {
		await page.setViewportSize({ width: windowWidth, height: 870 });
		await page.goto('/sessions.html?artifacts&artifactExamples');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.slides').click();
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const handle = canvas.locator('.ash-index-rail summary');
		const thumbnails = canvas.getByRole('navigation', { name: 'Slide thumbnails' });
		await expect(canvas).toBeVisible();
		const outside = windowWidth - (await canvas.boundingBox())!.width;
		const resize = async (width: number) => {
			await page.setViewportSize({ width: outside + width, height: 870 });
			await expect.poll(async () => (await canvas.boundingBox())!.width).toBe(width);
		};
		return { canvas, handle, thumbnails, resize };
	}

	test('Slides opens compact in a medium editor and remembers explicit thumbnail choices', async () => {
		const { page, info } = browserTests;
		const { canvas, handle, thumbnails, resize } = await openSlidesForResize(page, 1512);
		await expect(handle).toBeVisible();
		await resize(1023);
		await expect(handle).toBeVisible();
		await resize(1024);
		await expect(thumbnails).toBeVisible();
		await resize(1009);
		await expect(thumbnails).toBeVisible();
		await resize(1008);
		await expect(handle).toBeVisible();
		await resize(850);
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await canvas.screenshot({ path: info.outputPath('slides-compact-dark.png') });
		await chooseSlidesView(page, 'Slide thumbnails');
		await expect(thumbnails).toBeVisible();
		await canvas.screenshot({ path: info.outputPath('slides-sidebar-dark.png') });
		await resize(639);
		await expect(handle).toBeVisible();
		await resize(640);
		await expect(thumbnails).toBeVisible();
		await chooseSlidesView(page, 'Slide thumbnails');
		await resize(1100);
		await expect(handle).toBeVisible();
		await page.reload();
		await page.locator('body[data-ready="true"]').waitFor();
		await expect(handle).toBeVisible();
		await expect.poll(async () => (await canvas.boundingBox())!.width).toBe(1100);
	});

	test('Slides fits and centers the page in the same frame as the thumbnail layout', async () => {
		const { page } = browserTests;
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		const { canvas, thumbnails, resize } = await openSlidesForResize(page, 1512);
		await resize(850);
		const slide = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
		const fit = canvas.locator('.ash-canvas-page-fit');
		const toggle = () => chooseSlidesView(page, 'Slide thumbnails');
		await chooseSlidesView(page, 'Speaker notes');
		await expect.poll(async () => (await slide.boundingBox())!.width).toBeCloseTo(754, 1);
		const compact = (await slide.boundingBox())!;
		// Observe the first layout that reserves space, before a delayed transform could catch up.
		const firstLayout = await fit.evaluateHandle(area => {
			const stage = area.parentElement!;
			const page = stage.querySelector('.ash-sessions-design-shapes > svg[data-shape-id]')!;
			const tools = stage.querySelector('.ash-floating-toolbar:not(.ash-slide-selection-toolbar)')!;
			const notes = stage.querySelector('.ash-slide-notes')!;
			const initial = area.clientWidth;
			const changed = new Promise<{ page: DOMRect; tools: DOMRect; notes: DOMRect; }>(resolve => {
				const observer = new ResizeObserver(() => {
					if (area.clientWidth === initial) return;
					observer.disconnect();
					resolve({ page: page.getBoundingClientRect(), tools: tools.getBoundingClientRect(), notes: notes.getBoundingClientRect() });
				});
				observer.observe(area);
			});
			return { changed };
		});
		await toggle();
		const sidebar = (await thumbnails.boundingBox())!;
		const { pinned, center, notes } = await firstLayout.evaluate(async ({ changed }) => {
			const { page, tools, notes } = await changed;
			return { pinned: page.toJSON(), center: tools.x + tools.width / 2, notes: notes.toJSON() };
		});
		await firstLayout.dispose();
		expect(pinned.width).toBeCloseTo(850 - sidebar.width - 48, 1);
		expect(pinned.x).toBeCloseTo(sidebar.x + sidebar.width + 24, 1);
		expect(pinned.y + pinned.height / 2).toBeCloseTo(compact.y + compact.height / 2, 1);
		expect(center).toBeCloseTo(Math.round(pinned.x + pinned.width / 2), 1);
		expect(notes.x).toBeCloseTo(pinned.x, 1);
		expect(notes.width).toBeCloseTo(pinned.width, 1);
		expect(notes.y).toBeCloseTo(pinned.bottom + 4, 1);
		await toggle();
		await expect.poll(() => slide.boundingBox()).toEqual(compact);
		await chooseSlidesView(page, 'Speaker notes');

		// With height limiting the scale, only the horizontal center moves.
		await page.setViewportSize({ width: page.viewportSize()!.width, height: 375 });
		await expect.poll(async () => (await slide.boundingBox())!.height).toBeCloseTo(200, 1);
		const short = (await slide.boundingBox())!;
		await toggle();
		await expect.poll(async () => (await slide.boundingBox())!.x).toBeCloseTo(short.x + sidebar.width / 2, 1);
		const shifted = (await slide.boundingBox())!;
		expect(shifted.width).toBeCloseTo(short.width, 1);
		expect(shifted.y).toBeCloseTo(short.y, 1);
		await chooseSlidesView(page, 'Rulers');
		const area = (await fit.boundingBox())!;
		expect((await slide.boundingBox())!.height).toBeCloseTo(area.height - 48, 1);
	});

	test('Slides keeps the bottom tools centered beside thumbnails and below speaker notes', async () => {
		const { page } = browserTests;
		const { canvas, handle, thumbnails, resize } = await openSlidesForResize(page, 1512);
		const tools = canvas.locator('.ash-floating-toolbar:not(.ash-slide-selection-toolbar)');
		const notes = canvas.getByRole('textbox', { name: 'Speaker notes' });
		const bounds = async () => (await tools.boundingBox())!;
		const toggle = () => chooseSlidesView(page, 'Slide thumbnails');
		await resize(1091);
		await expect(thumbnails).toBeVisible();
		const editor = (await canvas.boundingBox())!;
		const pinned = await bounds();
		expect(editor.y + editor.height - pinned.y - pinned.height).toBe(12);
		expect(pinned.x + pinned.width / 2).toBeCloseTo(editor.x + Math.round((editor.width + 192) / 2), 1);
		await chooseSlidesView(page, 'Speaker notes');
		await notes.fill('Discuss the figures');
		expect(await bounds()).toEqual(pinned);
		const note = (await notes.boundingBox())!;
		expect(note.y + note.height).toBeLessThan(pinned.y);
		await toggle();
		await expect(handle).toBeVisible();
		const compact = await bounds();
		expect(compact).toEqual({ ...pinned, x: pinned.x - 96 });
		await handle.hover();
		await expect(thumbnails).toBeVisible();
		expect(await bounds()).toEqual(compact);
		await page.keyboard.press('Escape');
		await chooseSlidesView(page, '100%');
		await canvas.locator('.ash-canvas-viewport').dispatchEvent('wheel', { deltaX: 44 });
		expect(await bounds()).toEqual(compact);
		await toggle();
		await expect.poll(bounds).toEqual(pinned);
		await expect(notes).toHaveValue('Discuss the figures');

		// The full toolbar still fits with the two 8 px side insets in a narrow stage.
		await resize(435);
		await expect(handle).toBeVisible();
		await toggle();
		await expect(thumbnails).toBeVisible();
		await expect(tools.getByRole('button', { name: 'Ask Ash' })).toBeVisible();
		const narrow = await bounds();
		const sidebar = (await thumbnails.boundingBox())!;
		expect(narrow.x + narrow.width / 2).toBeCloseTo(sidebar.x + (435 + sidebar.width) / 2, 1);
		expect(narrow.y).toBe(pinned.y);
	});

	test('Slides keeps rulers, selection tools and notes aligned through thumbnail changes and zoom', async () => {
		const { page } = browserTests;
		const { canvas, thumbnails, handle, resize } = await openSlidesForResize(page, 1512);
		await resize(850);
		await chooseSlidesView(page, 'Speaker notes');
		await chooseSlidesView(page, 'Rulers');
		const slide = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
		const fit = canvas.locator('.ash-canvas-page-fit');
		const notes = canvas.getByRole('textbox', { name: 'Speaker notes' });
		await notes.fill('Keep this draft while switching layouts.');
		const tools = canvas.getByRole('toolbar', { name: 'Canvas tools' });
		await tools.getByRole('button', { name: 'Rectangle', exact: true }).click();
		const selection = canvas.locator('.ash-slide-shape-handles');
		const formatting = canvas.locator('.ash-slide-shape-toolbar');
		const horizontal = canvas.locator('[data-ruler="x"]');
		const vertical = canvas.locator('[data-ruler="y"]');
		const toggle = () => chooseSlidesView(page, 'Slide thumbnails');
		const check = async (inset: number) => {
			const area = (await fit.boundingBox())!;
			await expect.poll(async () => (await slide.boundingBox())!.width).toBeCloseTo(area.width - 2 * inset, 1);
			const frame = (await slide.boundingBox())!;
			const x = (await horizontal.locator('.ash-slide-ruler-selection rect').boundingBox())!;
			const y = (await vertical.locator('.ash-slide-ruler-selection rect').boundingBox())!;
			const object = (await selection.boundingBox())!;
			const bar = (await formatting.boundingBox())!;
			expect(x.x).toBeCloseTo(object.x, 1);
			expect(x.width).toBeCloseTo(object.width, 1);
			expect(y.y).toBeCloseTo(object.y, 1);
			expect(y.height).toBeCloseTo(object.height, 1);
			expect(x.y + x.height).toBeCloseTo(frame.y - 4, 1);
			expect(y.x + y.width).toBeCloseTo(frame.x - 4, 1);
			expect(bar.x).toBeGreaterThanOrEqual(area.x + 7);
			expect(bar.x + bar.width).toBeLessThanOrEqual(area.x + area.width - 7);
			const field = (await notes.boundingBox())!;
			expect(bar.y + bar.height).toBeLessThan(field.y);
			expect(bar.y >= frame.y || bar.y + bar.height <= frame.y - 24).toBe(true);
			expect(field.x + field.width / 2).toBeCloseTo(frame.x + frame.width / 2, 1);
			await expect(notes).toHaveValue('Keep this draft while switching layouts.');
			return { frame, object, bar, x, y };
		};
		const before = await check(72);
		await handle.hover();
		await expect(thumbnails).toBeVisible();
		expect(await check(72)).toEqual(before);
		await page.keyboard.press('Escape');
		await toggle();
		await check(24);
		await toggle();
		expect(await check(72)).toEqual(before);

		// At manual zoom, the page can extend under the rail. Keep the scales in the visible area.
		await chooseSlidesView(page, '100%');
		const left = () => vertical.evaluate(node => (node as SVGSVGElement).getScreenCTM()!.e);
		expect(await left()).toBeCloseTo((await fit.boundingBox())!.x + 40, 1);
		await toggle();
		expect(await left()).toBeCloseTo((await fit.boundingBox())!.x, 1);
		await chooseSlidesView(page, 'Fit the slide');
		await resize(410);
		await toggle();
		await check(24);
		await resize(300);
		await check(24);
		await chooseSlidesView(page, 'Grid');
		await expect(horizontal).toBeHidden();
		await chooseSlidesView(page, 'One slide');
		await check(24);
	});

	test('Slides sizes speaker notes around the projected page without making it move as text wraps', async () => {
		const { page } = browserTests;
		const { canvas, handle, thumbnails, resize } = await openSlidesForResize(page, 1512);
		const notes = canvas.getByRole('textbox', { name: 'Speaker notes' });
		const slide = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
		const toggle = () => chooseSlidesView(page, 'Slide thumbnails');
		const check = async (width: number, lineWidth: number) => {
			await expect.poll(async () => (await notes.boundingBox())!.width).toBeCloseTo(width, 1);
			const box = (await notes.boundingBox())!;
			const frame = (await slide.boundingBox())!;
			expect(box.x + box.width / 2).toBeCloseTo(frame.x + frame.width / 2, 1);
			expect(box.y).toBeCloseTo(frame.y + frame.height + 4, 1);
			expect(await notes.evaluate(el => parseFloat(getComputedStyle(el).paddingInlineStart))).toBe(0);
			expect(box.width - await notes.evaluate(el => parseFloat(getComputedStyle(el).paddingInlineEnd))).toBeCloseTo(lineWidth, 1);
			return box;
		};
		await resize(1091);
		await chooseSlidesView(page, 'Speaker notes');
		const first = await check(851, 780);
		const before = await slide.boundingBox();
		const text = 'Show the launch plan and discuss feedback from the pilot. '.repeat(24);
		await notes.fill(text);
		expect((await check(851, 780)).height).toBeGreaterThan(first.height);
		expect(await slide.boundingBox()).toEqual(before);
		await toggle();
		const compact = await check(995, 780);
		await handle.hover();
		await expect(thumbnails).toBeVisible();
		expect(await notes.boundingBox()).toEqual(compact);
		await page.keyboard.press('Escape');

		// A short stage gives notes a wider minimum, centered below the slide.
		await page.setViewportSize({ width: page.viewportSize()!.width, height: 415 });
		await check(520, 520);
		await toggle();
		await check(520, 520);
		await resize(410);
		await expect(handle).toBeVisible();
		await toggle();
		// 410 px minus the 147 px sidebar leaves 263 px for the stage.
		await check(239, 215);
		await expect(notes).toHaveValue(text);
	});

	test('Slides keeps zoomed content anchored to the page area when toggling thumbnails', async () => {
		const { page } = browserTests;
		const { canvas, thumbnails, resize } = await openSlidesForResize(page, 1512);
		await resize(850);
		const slide = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
		const bounds = async () => (await slide.boundingBox())!;
		const toggle = () => chooseSlidesView(page, 'Slide thumbnails');
		await chooseSlidesView(page, 'Speaker notes');
		const notes = canvas.getByRole('textbox', { name: 'Speaker notes' });
		await chooseSlidesView(page, '100%');
		const centered = await bounds();
		await canvas.locator('.ash-canvas-viewport').dispatchEvent('wheel', { deltaX: 32 });
		const panned = await bounds();
		expect(panned.x).toBeCloseTo(centered.x - 32, 1);
		expect((await notes.boundingBox())!.x).toBeCloseTo(panned.x, 1);
		await toggle();
		const sidebar = (await thumbnails.boundingBox())!;
		await expect.poll(async () => (await bounds()).x).toBeCloseTo(panned.x + sidebar.width, 1);
		expect((await notes.boundingBox())!.x).toBeCloseTo(panned.x + sidebar.width, 1);
		expect((await bounds()).width).toBeCloseTo(1280, 1);
		expect((await bounds()).y).toBeCloseTo(panned.y, 1);
		await toggle();
		await expect.poll(bounds).toEqual(panned);

		await chooseSlidesView(page, 'Fit the slide');
		const fit = await bounds();
		await canvas.press('ControlOrMeta+Minus');
		const smaller = await bounds();
		expect(smaller.width).toBeLessThan(fit.width);
		await toggle();
		const pinnedFit = 850 - sidebar.width - 48;
		await expect.poll(async () => (await bounds()).width / pinnedFit).toBeCloseTo(smaller.width / fit.width, 4);
		await toggle();
		await expect.poll(async () => (await bounds()).width).toBeCloseTo(smaller.width, 1);

		// Focusing zoomed notes must move the page, never the surrounding editor.
		await chooseSlidesView(page, '100%');
		await page.setViewportSize({ width: page.viewportSize()!.width, height: 512 });
		const editor = (await canvas.boundingBox())!;
		const tools = canvas.locator('.ash-floating-toolbar:not(.ash-slide-selection-toolbar)');
		const bottom = (await tools.boundingBox())!;
		await notes.focus();
		await expect.poll(async () => {
			const field = (await notes.boundingBox())!;
			return field.x >= editor.x && field.y + field.height < bottom.y;
		}).toBe(true);
		expect(await canvas.boundingBox()).toEqual(editor);
		expect(await tools.boundingBox()).toEqual(bottom);
		expect((await bounds()).width).toBeCloseTo(1280, 1);
		expect((await notes.boundingBox())!.x).toBeCloseTo((await bounds()).x, 1);
	});

	test('Slides keeps a narrow sidebar override only for the current editor', async () => {
		const { page } = browserTests;
		const { handle, thumbnails, resize } = await openSlidesForResize(page, 1512);
		await resize(620);
		await expect(handle).toBeVisible();
		await chooseSlidesView(page, 'Slide thumbnails');
		await expect(thumbnails).toBeVisible();
		await resize(850);
		await expect(thumbnails).toBeVisible();
		await resize(620);
		await expect(thumbnails).toBeVisible();
		await page.reload();
		await page.locator('body[data-ready="true"]').waitFor();
		await expect(handle).toBeVisible();
		await resize(850);
		await expect(thumbnails).toBeVisible();
	});

	test('Slides switches between a thumbnail sidebar and compact navigation at the editor width without losing the page or focus', async () => {
		const { page, info } = browserTests;
		const { canvas, handle, thumbnails, resize } = await openSlidesForResize(page, 1840);
		const viewport = canvas.locator('.ash-canvas-viewport');
		const slide = viewport.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
		const second = thumbnails.getByRole('button', { name: /^Slide 2\b/ });
		await expect(thumbnails).toBeVisible();
		const preview = second.locator(':scope > svg');
		const checkSidebar = async (width: number, expectedWidth: number) => {
			await resize(width);
			await expect.poll(async () => (await thumbnails.boundingBox())?.width).toBeCloseTo(expectedWidth, 0);
			await expect.poll(async () => (await preview.boundingBox())?.width).toBeCloseTo(expectedWidth - 57, 0);
			await expect.poll(async () => (await slide.boundingBox())!.width).toBeCloseTo(width - expectedWidth - 48, 0);
		};
		await checkSidebar(1024, 192);
		await checkSidebar(640, 147);
		await checkSidebar(850, 171.61);
		await expect(handle).toBeHidden();
		const sidebar = (await thumbnails.boundingBox())!;
		expect((await viewport.boundingBox())!.x).toBeCloseTo(sidebar.x, 0);
		expect((await slide.boundingBox())!.x).toBeGreaterThan(sidebar.x + sidebar.width);
		await thumbnails.getByRole('button').first().press('ArrowDown');
		await expect(second).toBeFocused();
		await expect(second).toHaveAttribute('aria-current', 'page');
		const id = await slide.getAttribute('data-shape-id');
		await canvas.screenshot({ path: info.outputPath('slides-sidebar.png') });
		await resize(639);
		await expect(handle).toBeFocused();
		await expect(thumbnails).toBeHidden();
		await expect(canvas.locator('.ash-index-rail-marks > span').last()).toHaveClass('active');
		await expect(slide).toHaveAttribute('data-shape-id', id!);
		await handle.press('Enter');
		await expect(second).toBeFocused();
		await checkSidebar(850, 171.61);
		await expect(handle).toBeHidden();
		await expect(second).toBeFocused();
		await expect(second).toHaveAttribute('aria-current', 'page');
		await expect(slide).toHaveAttribute('data-shape-id', id!);
		await thumbnails.getByRole('button').first().click();
		await expect(slide).not.toHaveAttribute('data-shape-id', id!);
		await expect(thumbnails).toBeVisible();

		// Zoomed content and canvas gestures extend under the unused part of the sidebar.
		await chooseSlidesView(page, '100%');
		await expect.poll(async () => (await slide.boundingBox())!.width).toBeCloseTo(1280, 0);
		const zoomed = (await slide.boundingBox())!;
		const last = (await second.boundingBox())!;
		expect(zoomed.x).toBeLessThan(sidebar.x);
		const backdrop = () => thumbnails.evaluate(rail => {
			const style = getComputedStyle(rail, '::before');
			return { filter: style.backdropFilter, mask: style.maskImage, bottom: rail.getBoundingClientRect().top + parseFloat(style.height) };
		});
		const fade = await backdrop();
		expect(fade.filter).toContain('blur(');
		expect(fade.mask).toContain('linear-gradient');
		expect(fade.bottom).toBeGreaterThanOrEqual(last.y + last.height);
		expect(fade.bottom).toBeLessThanOrEqual(last.y + last.height + 10);
		const number = second.locator(':scope > span');
		await expect(number).toHaveCSS('color', 'rgb(255, 255, 255)');
		await second.hover();
		await page.mouse.down();
		await page.mouse.move(last.x + last.width - 8, last.y + 8, { steps: 3 });
		await expect(canvas.locator('.ash-slide-drag-preview .ash-slide-number')).toHaveCSS('color', 'rgb(255, 255, 255)');
		await page.keyboard.press('Escape');
		await page.mouse.up();
		await page.mouse.move(sidebar.x + sidebar.width - 16, last.y + last.height + 96);
		await page.mouse.wheel(24, 0);
		await expect.poll(async () => (await slide.boundingBox())!.x).toBeCloseTo(zoomed.x - 24, 0);
		await canvas.screenshot({ path: info.outputPath('slides-sidebar-zoomed.png') });
		await second.click();
		await expect(slide).toHaveAttribute('data-shape-id', id!);
		await expect(number).toHaveCSS('color', 'rgb(0, 0, 0)');
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		expect(await backdrop()).toMatchObject({ filter: 'none', mask: 'none' });
	});

	test('Slides thumbnail hover and actions keep the target separate from the current slide', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1840, height: 868 });
		await page.goto('/sessions.html?artifacts&artifactExamples');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.slides').click();
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const rail = canvas.getByRole('navigation', { name: 'Slide thumbnails' });
		const rows = rail.locator('.ash-slide-thumbnail');
		const second = rows.nth(1);
		const preview = second.locator(':scope > svg');
		const more = rail.getByRole('button', { name: 'More actions for Slide 2' });
		const append = rail.getByRole('button', { name: 'Add slide at end' });
		const action = (name: string) => page.getByRole('menuitem', { name, exact: true });
		await page.mouse.move(0, 0);
		await expect(rows.first()).toHaveAttribute('aria-current', 'page');
		await expect(more).toBeHidden();
		await expect(append).toBeHidden();
		const before = await preview.boundingBox();
		const shadow = await preview.evaluate(node => getComputedStyle(node).boxShadow);
		expect(shadow).not.toBe('none');
		await second.hover();
		await expect(more).toBeVisible();
		await expect(append).toBeVisible();
		await expect(preview).toHaveCSS('box-shadow', shadow);
		expect(await preview.boundingBox()).toEqual(before);
		await canvas.screenshot({ path: info.outputPath('slides-thumbnail-hover.png') });
		await more.click();
		await expect(more).toHaveAttribute('aria-expanded', 'true');
		await expect(action('Move slide later')).toBeDisabled();
		await page.keyboard.press('Escape');
		await expect(more).toBeFocused();
		await expect(rows.first()).toHaveAttribute('aria-current', 'page');

		await second.press('Shift+F10');
		await action('Move slide earlier').click();
		await expect(second).toHaveAttribute('aria-current', 'page');
		await expect(rows.first()).toHaveAccessibleName(/Launch schedule/);
		await rows.first().click({ button: 'right' });
		await action('Duplicate slide').click();
		await expect(rows).toHaveCount(3);
		await expect(second).toHaveAccessibleName(/Launch schedule/);
		await expect(second).toHaveAttribute('aria-current', 'page');
		await second.click({ button: 'right' });
		await action('Delete slide').click();
		await expect(rows).toHaveCount(2);
		await expect(second).toHaveAccessibleName(/Studio launch/);
		await expect(second).toHaveAttribute('aria-current', 'page');
		await page.mouse.move(0, 0);
		await second.press('Home');
		await page.keyboard.press('Tab');
		await expect(rail.getByRole('button', { name: 'More actions for Slide 1' })).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(append).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(rows).toHaveCount(3);
		await expect(rows.last()).toHaveAttribute('aria-current', 'page');
		await expect(canvas.getByRole('group', { name: 'Slide layout' })).toBeVisible();
	});

	test('Slides updates the cover badge and library preview without switching the active page', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1840, height: 868 });
		await page.goto('/sessions.html?artifacts&artifactExamples');
		await page.locator('body[data-ready="true"]').waitFor();
		const library = page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true });
		await library.click();
		const card = page.locator('.ash-artifacts-card.slides');
		const preview = card.locator('img');
		const original = await preview.getAttribute('src');
		await card.click();
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const rail = canvas.getByRole('navigation', { name: 'Slide thumbnails' });
		const rows = rail.locator('.ash-slide-thumbnail');
		const badge = rail.locator('.ash-slide-cover');
		const more = rail.getByRole('button', { name: 'More actions for Slide 2' });
		const setCover = page.getByRole('menuitem', { name: 'Set as cover', exact: true });
		await expect(rows.first()).toHaveAttribute('aria-current', 'page');
		await expect(badge).toHaveCount(0);
		await rows.nth(1).hover();
		await more.click();
		await setCover.click();
		await expect(rows.first()).toHaveAttribute('aria-current', 'page');
		await expect(rows.nth(1)).toHaveAccessibleDescription('Cover');
		await expect(badge).toBeVisible();
		const bounds = (await rows.nth(1).locator(':scope > svg').boundingBox())!;
		const icon = (await badge.boundingBox())!;
		expect(icon.x - bounds.x).toBeCloseTo(4, 0);
		expect(bounds.y + bounds.height - icon.y - icon.height).toBeCloseTo(4, 0);
		await canvas.screenshot({ path: info.outputPath('slides-cover.png') });
		await rows.nth(1).click({ button: 'right' });
		await expect(setCover).toBeDisabled();
		await page.keyboard.press('Escape');
		await library.click();
		await expect(preview).toBeVisible();
		await expect.poll(async () => await preview.getAttribute('src') !== original).toBe(true);
		await card.click();
		await expect(rows.nth(1)).toHaveAccessibleDescription('Cover');
		await chooseSlidesView(page, 'Grid');
		await rows.first().press('Shift+F10');
		await setCover.click();
		await expect(rows.first()).toHaveAccessibleDescription('Cover');
		await expect(badge).toHaveCount(1);
		await rows.first().click();
		await canvas.press('ControlOrMeta+z');
		await expect(rows.nth(1)).toHaveAccessibleDescription('Cover');
		await expect(badge).toHaveCount(1);
	});

	test('Slides drags a thumbnail across insertion gaps with its hover style, preserves selection and cancels cleanly', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1840, height: 868 });
		await page.goto('/sessions.html?artifacts&artifactExamples');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.slides').click();
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const rail = canvas.getByRole('navigation', { name: 'Slide thumbnails' });
		const rows = rail.locator('.ash-list-row');
		const slides = rail.locator('.ash-slide-thumbnail');
		await expect(rail.locator('.ash-grid-list')).toHaveCount(0);
		await expect(rows).toHaveCount(2);
		const floating = canvas.locator('.ash-slide-drag-preview');
		const preview = floating.locator('.ash-slide-thumbnail');
		const marker = rail.locator('.ash-dnd-drop-before, .ash-dnd-drop-after');
		const move = async (index: number, dx = 0, dy = 0) => {
			const box = (await slides.nth(index).locator(':scope > svg').boundingBox())!;
			await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 4 });
		};
		const hoverOutline = async (index: number) => {
			const svg = slides.nth(index).locator(':scope > svg');
			await page.mouse.move(0, 0);
			const idle = await svg.evaluate(node => getComputedStyle(node).outline);
			await move(index);
			await expect(svg).not.toHaveCSS('outline', idle);
			return svg.evaluate(node => getComputedStyle(node).outline);
		};
		await slides.nth(1).click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Set as cover' }).click();
		const sidebarHover = await hoverOutline(1);
		const source = (await slides.nth(1).boundingBox())!;
		await page.mouse.down();
		await expect(slides.nth(1).locator(':scope > svg')).toHaveCSS('outline', sidebarHover);
		await move(1, 12);
		await expect(floating).toHaveAttribute('inert', '');
		await expect(floating).toHaveAttribute('aria-hidden', 'true');
		await expect(floating).toHaveCSS('opacity', '0.9');
		await expect(floating.locator('.ash-slide-number')).toHaveText('2');
		await expect(floating.locator('.ash-slide-more')).toBeVisible();
		await expect(floating.locator('.ash-slide-append')).toHaveCount(0);
		await expect(preview).not.toHaveAttribute('aria-current');
		const moved = (await preview.boundingBox())!;
		expect(moved.x - source.x).toBeCloseTo(12);
		expect(moved.y).toBeCloseTo(source.y);
		expect(moved.width).toBeCloseTo(source.width);
		expect(moved.height).toBeCloseTo(source.height);
		await page.keyboard.press('Escape');
		await expect(floating).toHaveCount(0);
		await expect(rail.locator('.ash-dnd-dragging')).toHaveCount(0);
		await page.mouse.up();
		await expect(slides.first()).toHaveAttribute('aria-current', 'page');
		await move(1);
		await page.mouse.down();
		await move(0, 36, 12);
		// ListView normalizes 'after' to the next row's leading edge.
		await expect(rows.nth(1)).toHaveClass(/ash-dnd-drop-before/);
		expect(await marker.evaluate(node => getComputedStyle(node, '::before').height)).toBe('4px');
		await expect(floating.locator('.ash-slide-cover')).toBeVisible();
		await expect(preview.locator(':scope > svg')).toHaveCSS('outline', sidebarHover);
		await expect(slides.nth(1).locator(':scope > svg')).toHaveCSS('outline', sidebarHover);
		await expect(slides.nth(1)).toHaveCSS('opacity', '0.4');
		await expect(rail.locator('.ash-slide-more').last()).toBeVisible();
		await expect(rail.locator('.ash-slide-more').last()).toHaveCSS('opacity', '0.4');
		await expect(rail.locator('.ash-slide-more').first()).toBeHidden();
		await move(0, 36, -12);
		await expect(rows.first()).toHaveClass(/ash-dnd-drop-before/);
		await expect(marker).toHaveCount(1);
		await canvas.screenshot({ path: info.outputPath('slides-drag.png') });
		await page.mouse.up();
		await expect(marker).toHaveCount(0);
		await expect(floating).toHaveCount(0);
		await expect(slides.first()).toHaveAccessibleDescription('Cover');
		await expect(slides.nth(1)).toHaveAttribute('aria-current', 'page');
		await canvas.press('ControlOrMeta+z');
		await expect(slides.nth(1)).toHaveAccessibleDescription('Cover');

		await chooseSlidesView(page, 'Grid');
		await move(0);
		await page.mouse.down();
		await move(1, 32);
		await expect(floating).toHaveCSS('opacity', '0.9');
		await expect(preview).toHaveAttribute('aria-current', 'page');
		await expect(preview.locator(':scope > svg')).toHaveCSS('outline-width', '3px');
		await expect(floating.locator('.ash-slide-more')).toBeVisible();
		await expect(rail.locator('.ash-grid-list .ash-slide-entry').nth(1)).toHaveClass(/ash-dnd-drop-after/);
		expect(await marker.evaluate(node => getComputedStyle(node, '::before').width)).toBe('4px');
		await page.mouse.up();
		await expect(slides.first()).toHaveAccessibleDescription('Cover');
		await expect(slides.nth(1)).toHaveAttribute('aria-current', 'page');
		await page.keyboard.down('Alt');
		const gridHover = await hoverOutline(0);
		await page.mouse.down();
		await move(1, 32);
		await expect(rail.locator('.ash-list-copying')).toHaveCSS('cursor', 'copy');
		await expect(slides.first()).toHaveCSS('opacity', '1');
		await expect(slides.first().locator(':scope > svg')).toHaveCSS('outline', gridHover);
		await expect(preview.locator(':scope > svg')).toHaveCSS('outline', gridHover);
		await expect(rail.locator('.ash-slide-more').first()).toBeVisible();
		await expect(rail.locator('.ash-slide-more').last()).toBeHidden();
		await expect(floating.locator('.ash-slide-cover')).toBeVisible();
		await page.mouse.up();
		await page.keyboard.up('Alt');
		await expect(slides).toHaveCount(3);
		await expect(slides.first().locator(':scope > svg')).not.toHaveCSS('outline', gridHover);
		await expect(slides.last()).toHaveAccessibleName(/Launch schedule/);
		await expect(rail.locator('.ash-slide-cover')).toHaveCount(1);
	});

	test('Slides scrolls during a drag after the source thumbnail leaves the virtual list', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1840, height: 760 });
		await page.goto('/sessions.html?artifacts&artifactExamples');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.slides').click();
		const rail = page.getByRole('navigation', { name: 'Slide thumbnails' });
		const viewport = rail.locator('.ash-scrollbar-viewport');
		const add = page.getByRole('button', { name: 'Add slide', exact: true });
		for (let i = 0; i < 14; i++) await add.click();
		await viewport.evaluate(node => { node.scrollTop = 0; });
		const source = rail.getByRole('button', { name: /Studio launch/ });
		await source.hover();
		await page.mouse.down();
		const area = (await viewport.boundingBox())!;
		await page.mouse.move(area.x + 80, area.y + area.height - 4, { steps: 6 });
		await expect(source).toHaveCount(0);
		await expect(page.locator('.ash-slide-drag-preview .ash-slide-number')).toHaveText('1');
		await expect(rail.locator('.ash-list-row.ash-dnd-drop-after .ash-slide-thumbnail')).toHaveAccessibleName('Slide 16');
		await page.mouse.up();
		await expect(source).toHaveAccessibleName(/^Slide 16\b/);
		await expect(rail.locator('.ash-dnd-drop-before, .ash-dnd-drop-after')).toHaveCount(0);

		await source.focus();
		await viewport.evaluate(node => { node.scrollTop = 0; });
		await expect(viewport).toBeFocused();
		await page.keyboard.press('ArrowDown');
		await expect(rail.locator('[aria-current]')).toHaveAccessibleName(/^Slide 2\b/);
		await expect(rail.locator('[aria-current]')).toBeFocused();
	});

	test('Slides waits for hover intent on the marks and keeps the preview across quick returns', async () => {
		const { page } = browserTests;
		const { canvas, handle, thumbnails } = await openSlidesForResize(page, 1512);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect(handle).toBeVisible();
		const box = (await handle.boundingBox())!;
		const x = box.x + box.width / 2;
		const y = box.y + box.height / 2;
		const moveAway = () => page.mouse.move(x + 250, y);
		await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
		await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
		await page.mouse.move(x, y);
		await page.clock.runFor(59);
		await expect(thumbnails).toBeHidden();
		await moveAway();
		await page.clock.runFor(100);
		await expect(thumbnails).toBeHidden();
		await page.mouse.move(x, y);
		await page.clock.runFor(60);
		await expect(thumbnails).toBeVisible();
		await moveAway();
		await page.clock.runFor(99);
		await expect(thumbnails).toBeVisible();
		await page.mouse.move(x + 100, y);
		await page.clock.runFor(100);
		await expect(thumbnails).toBeVisible();
		await moveAway();
		await page.clock.runFor(100);
		await expect(thumbnails).toBeHidden();

		// Passing between the arrows restarts the longer delay only after moving over 3px.
		const next = canvas.locator('.ash-index-rail').getByRole('button', { name: 'Next page' });
		await next.hover();
		await page.mouse.move(x, y + 6);
		await page.clock.runFor(199);
		await expect(thumbnails).toBeHidden();
		await page.mouse.move(x, y + 2);
		await page.clock.runFor(199);
		await expect(thumbnails).toBeHidden();
		await page.mouse.move(x, y - 1);
		await page.clock.runFor(1);
		await expect(thumbnails).toBeVisible();
		await page.keyboard.press('Escape');
		await page.mouse.move(x, y);
		await page.clock.runFor(200);
		await expect(thumbnails).toBeHidden();
	});

	test('Slides shares the index rail and previews thumbnails without moving the slide', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1232, height: 870 });
		await page.goto('/sessions.html?artifacts&artifactExamples');
		await page.locator('body[data-ready="true"]').waitFor();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.slides').click();
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const rail = canvas.locator('.ash-index-rail');
		const marks = rail.locator('.ash-index-rail-marks > span');
		const thumbnails = canvas.getByRole('navigation', { name: 'Slide thumbnails' });
		const slide = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
		const previous = rail.getByRole('button', { name: 'Previous page' });
		const next = rail.getByRole('button', { name: 'Next page' });
		await expect(previous).toBeDisabled();
		await next.click();
		await expect(next).toBeDisabled();
		await expect(marks.last()).toHaveClass('active');
		await previous.click();
		await expect(marks.first()).toHaveClass('active');
		await expect(thumbnails).toBeHidden();
		const add = page.getByRole('button', { name: 'Add slide', exact: true });
		for (const title of ['Pilot feedback', 'Launch checklist', 'Next steps']) {
			await add.click();
			await canvas.press('t');
			await canvas.locator('.ash-canvas-viewport').click();
			await page.keyboard.type(title);
		}
		await expect(marks).toHaveCount(5);
		const handle = rail.locator('summary');
		await handle.click();
		await expect(thumbnails).toBeVisible();
		await expect(thumbnails.getByRole('button').last()).toHaveAttribute('aria-current', 'page');
		await thumbnails.getByRole('button').first().click();
		await expect(thumbnails).toBeHidden();
		await expect(marks.first()).toHaveClass('active');
		await canvas.locator('.ash-canvas-viewport').hover();
		await page.mouse.wheel(0, 120);
		await expect(marks.nth(1)).toHaveClass('active');
		await page.mouse.wheel(0, 120);
		await expect(marks.nth(2)).toHaveClass('active');
		await page.mouse.move(0, 0);
		const before = await slide.boundingBox();
		const bounds = (await rail.boundingBox())!;
		expect(bounds.x + bounds.width).toBeLessThan(before!.x);
		expect(bounds.y + bounds.height / 2).toBeCloseTo(before!.y + before!.height / 2, 0);
		await canvas.screenshot({ path: info.outputPath('slides-rail.png') });
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		const motion = (hold = false) => rail.evaluate(async (node, hold) => {
			const card = node.querySelector<HTMLElement>('.ash-index-rail-card')!;
			const surface = node.querySelector<HTMLElement>('.ash-index-rail-surface')!;
			const panel = node.querySelector<HTMLElement>('.ash-index-rail-panel')!;
			const marks = node.querySelector<HTMLElement>('.ash-index-rail-marks')!;
			const start = performance.now();
			while (!card.getAnimations().length) {
				if (performance.now() - start > 3000) throw new Error('Missing thumbnail motion');
				await new Promise(requestAnimationFrame);
			}
			const duration = Number(card.getAnimations()[0].effect!.getTiming().duration);
			const animations = [card, surface, panel, marks].flatMap(element => element.getAnimations());
			const sample = (time: number) => {
				for (const animation of animations) {
					animation.pause();
					animation.currentTime = time;
				}
				return {
					width: card.getBoundingClientRect().width,
					previewOffset: card.querySelector('.ash-slide-thumbnail > svg')!.getBoundingClientRect().left - marks.getBoundingClientRect().left,
					progress: animations[0].effect!.getComputedTiming().progress!,
					surface: Number(getComputedStyle(surface).opacity),
					content: Number(getComputedStyle(panel).opacity),
					marks: marks.getBoundingClientRect().height,
				};
			};
			const first = sample(0);
			const early = sample(10);
			const middle = sample(duration / 2);
			if (!hold) for (const animation of animations) animation.play();
			return { duration, first, early, middle, full: card.offsetWidth };
		}, hold);
		const [opening] = await Promise.all([motion(), handle.hover()]);
		expect(opening.duration).toBe(200);
		expect(opening.first.previewOffset).toBeCloseTo(0, 1);
		expect(opening.early.marks).toBeGreaterThan(opening.first.marks);
		expect(opening.early.surface).toBeGreaterThan(opening.early.content);
		expect(opening.middle.surface).toBe(1);
		expect(opening.middle.width).toBeGreaterThan(bounds.width);
		expect(opening.middle.width).toBeLessThan(opening.full);
		await expect(thumbnails).toBeVisible();
		await expect(thumbnails.getByRole('button').nth(2)).toHaveAttribute('aria-current', 'page');
		await expect(rail.locator('.ash-index-rail-marks')).toBeHidden();
		await expect(previous).toBeHidden();
		await expect(next).toBeHidden();
		await expect.poll(async () => (await thumbnails.boundingBox())!.width).toBeCloseTo(opening.full, 0);
		await canvas.screenshot({ path: info.outputPath('slides-thumbnails.png') });
		const panel = (await thumbnails.boundingBox())!;
		expect(panel.width).toBe(192);
		expect((await thumbnails.locator('.ash-slide-thumbnail > svg').first().boundingBox())!.width).toBeCloseTo(135, 0);
		expect(panel.x - (await canvas.boundingBox())!.x).toBeCloseTo(12, 0);
		expect(panel.x).toBeLessThan(bounds.x + bounds.width / 2);
		expect(panel.y).toBeLessThan(bounds.y);
		expect(panel.y + panel.height).toBeGreaterThan(bounds.y + bounds.height);
		expect(await slide.boundingBox()).toEqual(before);
		const [closing] = await Promise.all([motion(true), page.mouse.move(0, 0)]);
		expect(closing.duration).toBe(200);
		expect(closing.middle.width).toBeLessThan(closing.first.width);
		const resumed = await rail.evaluate(node => {
			node.querySelector('details')!.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
			const card = node.querySelector('.ash-index-rail-card')!;
			const timing = card.getAnimations()[0].effect!.getComputedTiming();
			return { width: card.getBoundingClientRect().width, progress: timing.progress, duration: timing.duration };
		});
		expect(resumed.width).toBeCloseTo(closing.middle.width, 0);
		expect(resumed.progress).toBeCloseTo(1 - closing.middle.progress, 4);
		expect(resumed.duration).toBe(200);
		await handle.hover();
		await expect.poll(async () => (await thumbnails.boundingBox())!.width).toBeCloseTo(opening.full, 0);
		// Return to the handle immediately after activation, without leaving the collapsing panel.
		const card = rail.locator('.ash-index-rail-card');
		await expect.poll(() => card.evaluate(node => node.getAnimations().length)).toBe(0);
		await Promise.all([motion(true), page.keyboard.press('Escape')]);
		await page.mouse.move(bounds.x + bounds.width / 2 + 1, bounds.y + bounds.height / 2);
		await expect(card.locator('nav')).toHaveAttribute('inert', '');
		await card.evaluate(node => node.closest('details')!.getAnimations({ subtree: true }).forEach(animation => animation.finish()));
		await expect(thumbnails).toBeHidden();
		await page.mouse.move(0, 0);
		await handle.hover();
		await expect(thumbnails).toBeVisible();
		await expect.poll(() => card.evaluate(node => node.getAnimations().length)).toBe(0);
		await Promise.all([motion(true), thumbnails.getByRole('button').nth(2).click()]);
		// The shrinking card can cross a stationary mouse. Only intentional movement should reopen it.
		await rail.locator('details').dispatchEvent('pointerenter', { pointerType: 'mouse', bubbles: false });
		await expect(card.locator('nav')).toHaveAttribute('inert', '');
		await handle.hover();
		await expect.poll(() => card.evaluate(node => node.getBoundingClientRect().width)).toBeCloseTo(opening.full, 0);
		await page.mouse.move(0, 0);
		await expect(rail.locator('details')).not.toHaveAttribute('open');
		await expect(thumbnails).toBeHidden();
		await expect(marks.nth(2)).toBeVisible();
		expect(await slide.boundingBox()).toEqual(before);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await handle.press('Enter');
		await expect(thumbnails.getByRole('button').nth(2)).toBeFocused();
		expect(await rail.locator('.ash-index-rail-card').evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
		await page.keyboard.press('Escape');
		await expect(handle).toBeFocused();
		await expect(thumbnails).toBeHidden();
		for (let i = 0; i < 9; i++) await add.click();
		await handle.hover({ position: { x: 12, y: 8 } });
		const rows = thumbnails.locator('.ash-slide-thumbnail');
		await expect(rows.first()).toBeInViewport();
		await expect(thumbnails.locator('[aria-current]')).toHaveCount(0);
		await expect(marks.last()).toHaveClass('active');
		await page.mouse.down();
		await page.mouse.up();
		await expect(marks.last()).toHaveClass('active');
		await page.mouse.wheel(0, 180);
		await expect.poll(() => thumbnails.locator('.ash-scrollbar-viewport').evaluate(node => node.scrollTop)).toBeGreaterThan(0);
		await page.mouse.move(0, 0);
		await expect(thumbnails).toBeHidden();
		await handle.press('Enter');
		await expect(rows.last()).toBeFocused();
		await expect(rows.last()).toBeInViewport();
		await expect(rows.last()).toHaveAttribute('aria-current', 'page');
		await expect(rows.last()).toHaveAccessibleName(/^Slide 14\b/);
		await page.keyboard.press('Home');
		await expect(rows.first()).toHaveAccessibleName(/^Slide 1\b/);
		await expect(rows.first()).toBeFocused();
		await expect(marks.first()).toHaveClass('active');
		await page.keyboard.press('End');
		await expect(rows.last()).toHaveAccessibleName(/^Slide 14\b/);
		await expect(rows.last()).toBeFocused();
		await expect(marks.last()).toHaveClass('active');
		await page.keyboard.press('Escape');
		await page.locator('.ash-artifact-editor-header').getByRole('button', { name: 'View', exact: true }).click();
		await page.locator('.ash-slides-view-menu').getByText('Grid', { exact: true }).click();
		const gridRows = thumbnails.locator('.ash-grid-list .ash-list-row');
		const columns = () => gridRows.first().locator('.ash-slide-thumbnail').count();
		const last = thumbnails.getByRole('button', { name: /^Slide 14\b/ });
		await expect(last).toHaveAttribute('aria-current', 'page');
		await expect(last).toBeInViewport({ ratio: 1 });
		await last.focus();
		await page.setViewportSize({ width: 1960, height: 870 });
		await expect.poll(columns).toBeGreaterThan(2);
		const wide = await columns();
		await expect(last).toBeFocused();
		await canvas.screenshot({ path: info.outputPath('slides-grid-wide.png') });
		await page.setViewportSize({ width: 1100, height: 520 });
		await expect.poll(columns).toBeLessThan(wide);
		await expect.poll(() => rows.count()).toBeLessThan(14);
		await expect(last).toBeFocused();
		await expect(last).toBeInViewport({ ratio: 1 });
		await expect(last).toHaveAttribute('aria-current', 'page');
		const previousRow = 14 - await columns();
		await page.keyboard.press('ArrowUp');
		await expect(thumbnails.locator('[aria-current]')).toHaveAccessibleName(new RegExp(`^Slide ${previousRow}\\b`));
		await page.keyboard.press('Home');
		await expect(rows.first()).toHaveAccessibleName(/^Slide 1\b/);
		await expect(rows.first()).toBeFocused();
		await canvas.screenshot({ path: info.outputPath('slides-grid.png') });
		await page.setViewportSize({ width: 1232, height: 870 });
		await rows.first().click();
		await handle.press('Enter');
		await expect(rows.first()).toBeFocused();
		await expect(rows.first()).toHaveAttribute('aria-current', 'page');
		await expect(thumbnails.getByRole('button', { name: /^Slide 14\b/ })).toHaveCount(0);
	});

	test('Slides zooms around the pointer on trackpad pinch and pans only after leaving fit mode', async () => {
		const { page, context } = browserTests;
		await page.setViewportSize({ width: 1400, height: 872 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const add = page.getByRole('button', { name: 'Add slide', exact: true });
		await page.getByRole('button', { name: 'Blank', exact: true }).click();
		await add.click();
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		await canvas.getByRole('button', { name: 'Blank', exact: true }).click();
		const slide = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
		const bounds = async () => (await slide.boundingBox())!;
		const viewport = canvas.locator('.ash-canvas-viewport');
		const area = (await viewport.boundingBox())!;
		const editor = (await canvas.boundingBox())!;
		expect(area.x).toBeCloseTo(editor.x, 0);
		expect(area.width).toBeCloseTo(editor.width, 0);
		expect(area.y + area.height).toBeCloseTo(editor.y + editor.height, 0);
		await expect.poll(async () => (await bounds()).width).toBeLessThan(area.width);
		const fit = await bounds();
		await viewport.dispatchEvent('wheel', { deltaX: 24 });
		expect(await bounds()).toEqual(fit);
		// Start in the empty canvas just below the slide.
		const x = Math.round(fit.x + fit.width / 3);
		const y = Math.round(fit.y + fit.height + 8);
		const session = await context.newCDPSession(page);
		const pinch = (scaleFactor: number) => session.send('Input.synthesizePinchGesture', { x, y, scaleFactor, gestureSourceType: 'mouse' });
		await pinch(2);
		const zoomed = await bounds();
		expect(zoomed.width).toBeGreaterThan(fit.width);
		expect((x - zoomed.x) / zoomed.width).toBeCloseTo((x - fit.x) / fit.width, 3);
		expect(await page.evaluate(() => window.visualViewport!.scale)).toBe(1);

		// The canvas can pan up to the fixed toolbar without moving it.
		const header = page.locator('.ash-editor-group-header .ash-artifact-editor-header');
		const top = (await header.boundingBox())!;
		expect(top.y + top.height).toBeLessThanOrEqual(area.y);
		await viewport.dispatchEvent('wheel', { ctrlKey: true, deltaY: -160, clientX: x, clientY: y });
		const enlarged = await bounds();
		expect(enlarged.y).toBeLessThan(area.y);
		await page.mouse.move(area.x + area.width / 2, area.y + 12);
		await page.mouse.wheel(0, -24);
		await expect.poll(async () => (await bounds()).y).toBeCloseTo(enlarged.y + 24, 0);
		expect(await header.boundingBox()).toEqual(top);

		// The slide and pointer input continue below the floating thumbnails.
		const last = (await canvas.getByRole('button', { name: 'Next page' }).boundingBox())!;
		const below = { x: last.x + last.width / 2, y: last.y + last.height + 12 };
		expect(below.y).toBeGreaterThan(last.y + last.height);
		expect(enlarged.x).toBeLessThan(below.x);
		await page.mouse.move(below.x, below.y);
		await page.mouse.wheel(24, 0);
		await expect.poll(async () => (await bounds()).x).toBeCloseTo(enlarged.x - 24, 0);
		await pinch(0.5);
		expect((await bounds()).width).toBeLessThan(enlarged.width);
		await viewport.dispatchEvent('wheel', { ctrlKey: true, deltaY: 2000, clientX: x, clientY: y });
		expect((await bounds()).width).toBeCloseTo(128, 0);
		await viewport.dispatchEvent('wheel', { metaKey: true, deltaY: -2000, clientX: x, clientY: y });
		expect((await bounds()).width).toBeCloseTo(5120, 0);
		// The space beside the bottom toolbar must still accept canvas gestures.
		const bottom = (await canvas.locator('.ash-floating-toolbar').boundingBox())!;
		const beforePan = await bounds();
		await page.mouse.move(bottom.x + bottom.width + 12, bottom.y + bottom.height / 2);
		await page.mouse.wheel(0, -24);
		await expect.poll(async () => (await bounds()).y).toBeCloseTo(beforePan.y + 24, 0);
		await canvas.press('ControlOrMeta+Digit0');
		await expect.poll(async () => (await bounds()).width).toBeCloseTo(fit.width, 0);
		expect((await bounds()).x).toBeCloseTo(fit.x, 0);
		expect((await bounds()).y).toBeCloseTo(fit.y, 0);
	});

	test('Slides moves both toolbars with a detached editor and restores the active slide', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1840, height: 940 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const header = page.locator('.ash-artifact-editor-header');
		const add = header.getByRole('button', { name: 'Add slide', exact: true });
		await page.getByRole('button', { name: 'Blank', exact: true }).click();
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const toolbarCount = await page.locator('.ash-floating-toolbar').count();
		await header.getByRole('button', { name: 'Artifact menu', exact: true }).click();
		const [popup] = await Promise.all([
			page.waitForEvent('popup'),
			page.getByRole('menuitem', { name: 'Open in new window', exact: true }).click(),
		]);
		const detached = popup.locator('.ash-artifact-popout-header');
		await expect(add).toHaveCount(0);
		await expect(detached.locator('.ash-toolbar')).toHaveCount(1);
		const detachedTools = popup.getByRole('region', { name: 'Design canvas' }).locator('.ash-floating-toolbar');
		await expect(detachedTools).toHaveCount(1);
		const comments = detached.getByRole('button', { name: 'Comment', exact: true });
		await detached.getByRole('button', { name: 'Comment options' }).click();
		await popup.getByRole('menuitem', { name: 'Show all comments' }).click();
		await expect(popup.getByRole('dialog', { name: 'Comments', exact: true })).toBeVisible();
		await popup.keyboard.press('Escape');
		await expect(comments).toBeFocused();
		await detached.getByRole('button', { name: 'Add slide', exact: true }).click();
		await detachedTools.getByRole('button', { name: 'Table', exact: true }).click();
		await detached.getByRole('button', { name: 'Return to main window', exact: true }).click();
		await expect.poll(() => popup.isClosed()).toBe(true);
		await expect(add).toBeVisible();
		await expect(header.getByRole('button', { name: 'Comment options' })).toBeVisible();
		await expect(header.locator('.ash-toolbar')).toHaveCount(1);
		await expect(page.locator('.ash-floating-toolbar')).toHaveCount(toolbarCount);
		await expect(canvas.locator('.ash-floating-toolbar')).toHaveCount(1);
		const pages = canvas.getByRole('navigation', { name: 'Slide thumbnails' }).getByRole('button');
		await expect(pages).toHaveCount(2);
		await expect(pages.last()).toHaveAttribute('aria-current', 'page');
		await expect(page.locator('.ash-sessions-design-shapes > svg[data-shape-id] svg[data-shape-id]')).toHaveCount(10);
	});

	test('Slides keeps one page centered and synchronizes editable content, thumbnails and presentation', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1400, height: 940 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const viewport = canvas.locator('.ash-canvas-viewport');
		const slide = viewport.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
		const handle = canvas.locator('.ash-index-rail summary');
		const rail = canvas.locator('.ash-slide-thumbnails');
		const items = rail.locator('.ash-slide-thumbnail');
		const add = page.getByRole('button', { name: 'Add slide', exact: true });
		const header = page.locator('.ash-editor-group-header .ash-artifact-editor-header');
		const checkFit = async () => {
			await expect(slide).toHaveCount(1);
			await expect.poll(async () => {
				const bounds = (await viewport.boundingBox())!;
				const rect = (await slide.boundingBox())!;
				const top = (await header.boundingBox())!;
				const left = await canvas.evaluate(editor =>
					editor.querySelector(':scope > .ash-slide-thumbnails')?.getBoundingClientRect().right) ?? bounds.x;
				const right = bounds.x + bounds.width;
				const bottom = await canvas.locator('.ash-floating-toolbar').evaluate(toolbar =>
					toolbar.getBoundingClientRect().top - parseFloat(getComputedStyle(toolbar).marginTop));
				return top.y + top.height <= bounds.y && rect.x > left && rect.y > bounds.y && rect.x + rect.width < right && rect.y + rect.height < bottom &&
					Math.abs(rect.x + rect.width / 2 - (left + right) / 2) < 1 &&
					Math.abs(rect.y + rect.height / 2 - (bounds.y + bottom) / 2) < 1 &&
					Math.abs(rect.width / rect.height - 16 / 9) < 0.01;
			}).toBe(true);
		};
		await canvas.getByRole('button', { name: 'Blank', exact: true }).click();
		await checkFit();
		await expect(viewport).toHaveCSS('background-image', 'none');
		const before = await slide.boundingBox();
		await viewport.hover();
		await page.mouse.wheel(160, 120);
		const belowThumbnails = (await viewport.boundingBox())!.height - 8;
		await viewport.dragTo(viewport, { sourcePosition: { x: 8, y: 8 }, targetPosition: { x: 90, y: belowThumbnails } });
		await viewport.dragTo(viewport, { targetPosition: { x: 110, y: belowThumbnails } });
		await canvas.press('ArrowRight');
		await canvas.press('+');
		await canvas.press('0');
		expect(await slide.boundingBox()).toEqual(before);
		await canvas.press('Shift+r');
		await viewport.click();
		await expect(items).toHaveCount(0);
		await add.click();
		await canvas.getByRole('button', { name: 'Table', exact: true }).click();
		await expect(items).toHaveCount(0);
		await handle.press('Enter');
		await expect(items).toHaveCount(2);
		await expect(items.first().locator('path[data-shape-id]')).toHaveCount(1);
		await expect(items.nth(1)).toHaveAttribute('aria-current', 'page');
		await page.keyboard.press('Escape');
		await expect(rail).toBeHidden();
		await expect(slide.locator('svg[data-shape-id]')).toHaveCount(10);
		await canvas.press('ControlOrMeta+a');
		await canvas.press('Delete');
		await expect(slide.locator('svg[data-shape-id]')).toHaveCount(0);
		await handle.press('Enter');
		await expect(items.first().locator('path[data-shape-id]')).toHaveCount(1);
		await expect(items.nth(1).locator('svg[data-shape-id] svg[data-shape-id]')).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(rail).toBeHidden();
		await canvas.press('ControlOrMeta+z');
		await handle.hover();
		await expect(rail).toBeVisible();
		await expect(items.nth(1).locator('svg[data-shape-id] svg[data-shape-id]')).toHaveCount(10);
		await items.first().click();
		await expect(rail).toBeHidden();
		await expect(slide.locator('path[data-shape-id]')).toHaveCount(1);
		await handle.press('Enter');
		await expect(items.first()).toBeFocused();
		await items.first().press('ArrowDown');
		await expect(items.nth(1)).toBeFocused();
		await items.nth(1).press('Escape');
		await expect(handle).toBeFocused();
		await expect(rail).toBeHidden();
		await expect(page.locator('.ash-artifact-editor-header').getByRole('button', { name: /Move slide (earlier|later)/ })).toHaveCount(0);
		await canvas.press('Shift+F10');
		await expect(page.getByRole('menuitem', { name: 'Move slide later' })).toBeDisabled();
		await page.getByRole('menuitem', { name: 'Move slide earlier' }).click();
		await handle.press('Enter');
		await expect(items.first()).toHaveAttribute('aria-current', 'page');
		await expect(items.first().locator('svg[data-shape-id] svg[data-shape-id]')).toHaveCount(10);
		await page.keyboard.press('Escape');
		await expect(rail).toBeHidden();
		await expect(slide.locator('svg[data-shape-id]')).toHaveCount(10);
		await page.getByRole('button', { name: 'Present', exact: true }).click();
		const preview = page.getByRole('region', { name: 'Presentation preview' });
		await expect(header).toBeHidden();
		await preview.press('ArrowRight');
		await preview.press('Escape');
		await expect(header).toBeVisible();
		await expect(canvas.locator('.ash-index-rail-marks > span').nth(1)).toHaveClass('active');
		await expect(slide.locator('path[data-shape-id]')).toHaveCount(1);
		await add.click();
		await canvas.press('t');
		await viewport.click();
		await page.keyboard.type('Project overview');
		await handle.hover();
		await items.nth(1).click();
		await checkFit();
		await canvas.screenshot({ path: info.outputPath('slides-pages.png') });
		await page.setViewportSize({ width: 1200, height: 480 });
		await checkFit();
		expect((await slide.boundingBox())!.width).toBeLessThan(before!.width);
		await page.setViewportSize({ width: 760, height: 540 });
		await checkFit();
		await expect(canvas.locator('.ash-index-rail-marks > span').nth(1)).toHaveClass('active');
		await page.setViewportSize({ width: 1840, height: 940 });
		await checkFit();
		await expect(handle).toBeHidden();
		await expect(items.nth(1)).toHaveAttribute('aria-current', 'page');
	});

	test('Slides insertion toolbar shows media and shape choices with canvas-only shortcuts', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const tools = canvas.getByRole('toolbar', { name: 'Canvas tools' });
		const button = (name: string) => tools.getByRole('button', { name, exact: true });
		await page.getByRole('button', { name: 'Blank', exact: true }).click();
		await expect(tools.getByRole('button')).toHaveCount(6);
		await expect(button('Ask Ash')).toBeVisible();
		await expectFloatingToolbarLayout(tools);
		const iconColor = (name: string) => button(name).locator('.ash-icon').first().evaluate(icon => getComputedStyle(icon).color);
		await expect(button('Rectangle').locator('.ash-icon-square')).toHaveCSS('font-size', '20px');
		for (const [name, primary, width] of [['Insert media', 'Insert media', 42], ['Shape tools', 'Rectangle', 16]] as const) {
			const trigger = button(name);
			const chevron = trigger.locator('.ash-dropdown-menu-indicator > .ash-icon');
			await expect(chevron).toHaveAttribute('data-ash-icon-id', 'chevron-down-micro');
			await expect(chevron).toHaveCSS('font-size', '8px');
			await expect(chevron).toHaveCSS('color', await iconColor(primary));
			expect(await chevron.boundingBox()).toMatchObject({ width: 8, height: 8 });
			expect(await trigger.boundingBox()).toMatchObject({ width, height: 28 });
		}
		expect(await iconColor('Table')).toBe(await iconColor('Text'));
		const view = page.locator('.ash-artifact-editor-header').getByRole('button', { name: 'View', exact: true });
		await expect(view.locator('.ash-dropdown-menu-indicator > .ash-icon')).toHaveCSS('font-size', '12px');
		await view.click();
		const menu = page.locator('.ash-slides-view-menu');
		const check = menu.getByRole('menuitemcheckbox', { name: 'One slide' }).locator('.ash-icon-check-large:visible');
		const accent = await canvas.evaluate(element => getComputedStyle(element).getPropertyValue('--ash-accent-foreground').trim());
		const checkColor = Color.Format.CSS.formatRGB(Color.fromHex(accent));
		await expect(check).toHaveCSS('color', checkColor);
		const transparent = 'rgba(0, 0, 0, 0)';
		const gridOption = menu.locator('.ash-button').filter({ hasText: 'Grid' });
		await gridOption.hover();
		await expect(gridOption).not.toHaveCSS('background-color', transparent);
		const menuHover = await gridOption.evaluate(element => getComputedStyle(element).backgroundColor);
		await page.keyboard.press('Escape');
		await button('Insert media').click();
		await expect(page.locator('.ash-artifact-menu').getByRole('menuitem')).toHaveText(['Image', 'Video', 'Embed a video link', 'Artifact', 'From library']);
		await canvas.screenshot({ path: info.outputPath('slides-media.png') });
		await page.keyboard.press('Escape');
		await button('Rectangle').hover();
		await expect(page.getByRole('tooltip')).toHaveAccessibleName(/Rectangle.*R/);
		await button('Shape tools').click();
		const grid = page.locator('.ash-slide-shapes');
		await expect(grid.getByRole('button')).toHaveCount(10);
		const rectangle = grid.getByRole('button', { name: 'Rectangle', exact: true, pressed: true });
		const rounded = grid.getByRole('button', { name: 'Rounded rectangle' });
		await expect(rectangle).toBeFocused();
		const windowRoot = page.locator('.ash-sessions-window').first();
		for (const size of ['30px', '']) {
			await windowRoot.evaluate((node, value) => node.style.setProperty('--ash-toolbar-actionSize', value), size);
			await expect(rectangle).toHaveCSS('width', size || '28px');
			await expect(rectangle).toHaveCSS('height', size || '28px');
		}
		await expect(rectangle.locator('.ash-icon-square')).toBeVisible();
		await expect(rounded.locator('.ash-slide-shape-icon')).toBeVisible();
		await expect(rounded).toHaveCSS('background-color', transparent);
		await rounded.hover();
		await expect(rounded).toHaveCSS('background-color', menuHover);
		await expect(rectangle).toHaveCSS('color', checkColor);
		await expect(rectangle).not.toHaveCSS('background-color', transparent);
		await expect(page.getByRole('tooltip')).toHaveAccessibleName(/Rounded rectangle.*Shift.*R/i);
		await canvas.screenshot({ path: info.outputPath('slides-shapes.png') });
		await page.keyboard.press('ArrowRight');
		await page.keyboard.press('Enter');
		await expect(grid).toBeHidden();
		await expect(canvas).toBeFocused();
		const viewport = canvas.locator('.ash-canvas-viewport');
		const paths = viewport.locator('path[data-shape-id]');
		await expect(paths).toHaveCount(1);
		await expect(button('Rounded rectangle')).toHaveAttribute('aria-pressed', 'false');
		await button('Rounded rectangle').click();
		await expect(paths).toHaveCount(2);
		await expect(button('Rounded rectangle')).toHaveAttribute('aria-pressed', 'false');
		await page.keyboard.press('ControlOrMeta+z');
		await expect(paths).toHaveCount(1);
		await page.keyboard.press('ControlOrMeta+z');
		await expect(paths).toHaveCount(0);
		await page.keyboard.press('Shift+l');
		await expect(button('Connector')).toHaveAttribute('aria-pressed', 'true');
		await page.keyboard.press('r');
		await expect(button('Rectangle')).toHaveAttribute('aria-pressed', 'true');
		await page.keyboard.press('t');
		await expect(button('Text')).toHaveAttribute('aria-pressed', 'true');
		await canvas.locator('.ash-canvas-viewport').click();
		const text = canvas.locator('[contenteditable][data-artifact-canvas-text]');
		await expect(text).toBeFocused();
		await page.keyboard.type('rolT');
		await expect(text).toContainText('rolT');
		await button('Ask Ash').click();
		await expect(page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor')).toContainText('rolT');
	});

	test('Slides inserts shapes on the active slide and lets them move across the page edge', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1440, height: 960 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const tools = canvas.getByRole('toolbar', { name: 'Canvas tools' });
		const viewport = canvas.locator('.ash-canvas-viewport');
		const slide = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
		const objects = slide.locator(':scope > [data-shape-id]');
		const selection = canvas.locator('.ash-canvas-selection.visible rect');
		const blank = canvas.getByRole('button', { name: 'Blank', exact: true });
		await blank.click();
		await page.getByRole('button', { name: 'Add slide', exact: true }).click();
		await blank.click();
		await tools.getByRole('button', { name: 'Text', exact: true }).click();
		await expect(viewport).toHaveClass(/drawing-tool/);
		await expect(objects).toHaveCount(0);
		const rectangle = tools.getByRole('button', { name: 'Rectangle', exact: true });
		for (let i = 0; i < 3; i++) {
			await rectangle.click();
			await expect(objects).toHaveCount(i + 1);
			await expect(canvas).toBeFocused();
			await expect(viewport).not.toHaveClass(/drawing-tool/);
			const box = (await objects.last().boundingBox())!;
			const frame = (await slide.boundingBox())!;
			const scale = frame.width / 1280;
			expect(box.x + box.width / 2).toBeCloseTo(frame.x + frame.width / 2 + i * 20 * scale, 0);
			expect(box.y + box.height / 2).toBeCloseTo(frame.y + frame.height / 2 + i * 20 * scale, 0);
			const selected = (await selection.boundingBox())!;
			expect(selected.x + selected.width / 2).toBeCloseTo(box.x + box.width / 2, 0);
			expect(selected.y + selected.height / 2).toBeCloseTo(box.y + box.height / 2, 0);
		}
		await canvas.screenshot({ path: info.outputPath('slides-shape-stack.png') });
		const rect = objects.last();
		const box = (await rect.boundingBox())!;
		const frame = (await slide.boundingBox())!;
		const x = box.x + box.width / 2;
		const outside = frame.y + frame.height + 10;
		const drag = async (from: number, to: number) => {
			await page.mouse.move(x, from);
			await page.mouse.down();
			await page.mouse.move(x, to, { steps: 6 });
			await page.mouse.up();
		};
		await drag(box.y + box.height / 2, outside);
		await expect.poll(async () => (await rect.boundingBox())!.y + box.height).toBeGreaterThan(outside);
		await expect(slide).toHaveCSS('overflow', 'visible');
		await canvas.screenshot({ path: info.outputPath('slides-shape-outside.png') });
		await page.getByRole('button', { name: 'Present', exact: true }).click();
		const preview = page.getByRole('region', { name: 'Presentation preview' });
		await expect(preview.locator('.ash-artifacts-preview-scene > svg[data-shape-id]')).toHaveCSS('overflow', 'hidden');
		await preview.press('Escape');
		await viewport.dispatchEvent('wheel', { deltaMode: 1, deltaY: -1 });
		await expect(objects).toHaveCount(0);
		await viewport.dispatchEvent('wheel', { deltaMode: 1, deltaY: 1 });
		await expect(objects).toHaveCount(3);
		await drag(outside, box.y + box.height / 2);
		await expect.poll(async () => (await rect.boundingBox())!.y).toBeCloseTo(box.y, 0);
		await expect(selection).toHaveCount(1);

		await tools.getByRole('button', { name: 'Text', exact: true }).click();
		await expect(canvas.locator('.ash-slide-shape-toolbar')).toBeHidden();
		await page.mouse.click(x, outside);
		await expect(objects).toHaveCount(3);
		await page.mouse.move(frame.x + 30, frame.y + 40);
		await page.mouse.down();
		await page.mouse.move(frame.x + 180, frame.y + 90, { steps: 4 });
		await page.mouse.up();
		await expect(canvas.getByRole('textbox', { name: 'Edit text' })).toBeFocused();
		await expect(objects).toHaveCount(4);
		expect((await objects.last().boundingBox())!.width).toBeCloseTo(150, 0);
	});

	test('Slides text toolbar preserves ranges, paragraph styles and caret formatting', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		await canvas.getByRole('button', { name: 'Blank', exact: true }).click();
		await canvas.press('t');
		await canvas.locator('.ash-canvas-viewport').click();
		const text = canvas.getByRole('textbox', { name: 'Edit text' });
		const bar = canvas.getByRole('toolbar', { name: 'Text formatting' });
		const button = (name: string) => bar.getByRole('button', { name, exact: true });
		await expect(text).toBeFocused();
		await expect(bar).toBeVisible();
		await canvas.screenshot({ path: info.outputPath('slides-text-toolbar.png') });
		await expectFloatingToolbarLayout(bar);
		await expect(button('Body 30')).toBeVisible();
		for (const [primary, menu] of [['Underline', 'Decoration'], ['Bulleted list', 'Lists']]) {
			const split = bar.locator('.ash-split-action.separated').filter({ has: page.getByRole('button', { name: primary, exact: true }) });
			await expect(split.getByRole('button', { name: menu, exact: true })).toBeVisible();
			await expect(button(menu).locator('.ash-dropdown-menu-indicator > .ash-icon')).toHaveCSS('font-size', '8px');
		}
		const box = (await text.boundingBox())!;
		const toolbar = (await canvas.locator('.ash-slide-text-toolbar').boundingBox())!;
		expect(toolbar.x + toolbar.width / 2).toBeCloseTo(box.x + box.width / 2, -1);
		expect(toolbar.y - box.y - box.height).toBeCloseTo(8, -1);
		await page.keyboard.type('Hello');
		await page.keyboard.press('Shift+ArrowLeft');
		const runs = text.locator('span');
		await button('Bold').click();
		await expect(runs.last()).toHaveText('o');
		await expect(runs.last()).toHaveCSS('font-weight', '700');
		await expect(runs.first()).toHaveCSS('font-weight', '400');
		await button('Italic').click();
		await expect(runs.last()).toHaveCSS('font-style', 'italic');
		await button('Underline').click();
		await expect(runs.last()).toHaveCSS('text-decoration-line', 'underline');
		await button('Decoration').click();
		await page.getByRole('menuitemcheckbox', { name: 'Strikethrough', exact: true }).click();
		await expect(runs.last()).toHaveCSS('text-decoration-line', 'underline line-through');
		await button('Text color').click();
		const value = page.getByRole('textbox', { name: 'Color value', exact: true });
		await value.fill('336699');
		await value.press('Enter');
		await expect(runs.last()).toHaveCSS('color', 'rgb(51, 102, 153)');
		await expect(runs.first()).toHaveCSS('color', 'rgb(94, 93, 89)');
		await button('Body 30').click();
		await page.getByRole('menuitemcheckbox', { name: 'Heading', exact: true }).click();
		await expect(runs.last()).toHaveCSS('font-size', '44px');
		await expect(runs.first()).toHaveCSS('font-size', '30px');
		await button('Bulleted list').click();
		const paragraph = text.locator('[data-text-paragraph]');
		await expect(paragraph).toHaveCSS('list-style-type', 'disc');
		await button('Lists').click();
		await page.getByRole('menuitemcheckbox', { name: 'Numbered list', exact: true }).click();
		await expect(paragraph).toHaveCSS('list-style-type', 'decimal');
		await button('Text alignment').click();
		await page.getByRole('menuitemcheckbox', { name: 'Center', exact: true }).click();
		await expect(paragraph).toHaveCSS('text-align', 'center');
		await expect(text).toBeFocused();
		await page.keyboard.press('ControlOrMeta+z');
		await expect(paragraph).toHaveCSS('text-align', 'left');
		await page.keyboard.press('ArrowRight');
		await button('Italic').click();
		await page.keyboard.type('!');
		await expect(runs.last()).toHaveText('!');
		await expect(runs.last()).toHaveCSS('font-style', 'normal');
		await page.keyboard.press('Escape');
		await expect(text).toBeHidden();
		await button('Bold').click();
		await expect(canvas.locator('.ash-sessions-design-shapes [data-text-paragraph] span').first()).toHaveCSS('font-weight', '700');
		await button('Add comment').click();
		await expect(page.getByRole('dialog', { name: 'Comments', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await button('Text properties').click();
		await expect(page.locator('.ash-sessions-design-properties.visible').getByLabel('Font size', { exact: true })).toBeVisible();
	});

	test('Slides text sizing and overflow remain usable in a narrow editor', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1320, height: 868 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		await canvas.getByRole('button', { name: 'Blank', exact: true }).click();
		await canvas.press('t');
		await canvas.locator('.ash-canvas-viewport').click();
		const text = canvas.getByRole('textbox', { name: 'Edit text' });
		const bar = canvas.getByRole('toolbar', { name: 'Text formatting' });
		await bar.getByRole('button', { name: 'Body 30' }).click();
		await page.getByRole('menuitem', { name: 'Font size' }).hover();
		await page.getByRole('menuitem', { name: 'Custom size…' }).click();
		const size = page.getByRole('textbox', { name: 'Font size' });
		await size.fill('0');
		await size.press('Enter');
		await expect(page.getByText('Enter a positive font size.')).toBeVisible();
		await size.fill('35');
		await size.press('Enter');
		await expect(text.locator('span')).toHaveCSS('font-size', '35px');
		await expect(bar.getByRole('button', { name: 'Body 35' })).toBeVisible();
		await page.keyboard.press('Backspace');
		await bar.getByRole('button', { name: 'Bulleted list', exact: true }).click();
		await page.keyboard.type('First');
		await expect(text.locator('[data-text-paragraph]')).toHaveCSS('list-style-type', 'disc');
		await page.setViewportSize({ width: 760, height: 540 });
		const more = bar.getByRole('button', { name: 'More Actions', exact: true });
		await expect(more).toBeInViewport({ ratio: 1 });
		await expect.poll(() => bar.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
		const nw = (await canvas.locator('[data-canvas-resize="nw"]').boundingBox())!;
		const sw = (await canvas.locator('[data-canvas-resize="sw"]').boundingBox())!;
		expect(nw.y + nw.height).toBeLessThanOrEqual(sw.y + 0.01);
		await canvas.screenshot({ path: info.outputPath('slides-text-narrow.png') });
		await more.click();
		await page.getByRole('menuitem', { name: 'Add comment' }).click();
		await expect(page.getByRole('dialog', { name: 'Comments', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await canvas.locator('.ash-canvas-viewport').click({ position: { x: 15, y: 15 } });
		await expect(bar).toBeHidden();
	});

	test('Slides text links can be inserted, edited, removed and presented', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		await canvas.getByRole('button', { name: 'Blank', exact: true }).click();
		await canvas.press('t');
		await canvas.locator('.ash-canvas-viewport').click();
		const text = canvas.getByRole('textbox', { name: 'Edit text' });
		const bar = canvas.getByRole('toolbar', { name: 'Text formatting' });
		await page.keyboard.type('See here');
		for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft');
		await bar.getByRole('button', { name: 'Insert link' }).click();
		const url = page.getByRole('textbox', { name: /Insert link|Edit link/ });
		await url.fill('javascript:alert(1)');
		await url.press('Enter');
		await expect(page.getByText('Enter an HTTP or HTTPS URL.')).toBeVisible();
		await url.fill('https://example.org/');
		await url.press('Enter');
		const link = text.locator('[data-canvas-text-link]');
		await expect(link).toHaveText('here');
		const underline = bar.getByRole('button', { name: 'Underline', exact: true });
		await expect(underline).toHaveAttribute('aria-pressed', 'true');
		await underline.click();
		await expect(link).toHaveCSS('text-decoration-line', 'none');
		await underline.click();
		await expect(link).toHaveCSS('text-decoration-line', 'underline');
		await page.keyboard.press('ArrowRight');
		const edit = bar.getByRole('button', { name: 'Edit link' });
		await edit.click();
		await expect(url).toHaveValue('https://example.org/');
		await url.fill('https://example.org/slide');
		await url.press('Enter');
		await expect(link).toHaveAttribute('data-canvas-text-link', 'https://example.org/slide');
		await edit.click();
		await url.fill('');
		await url.press('Enter');
		await expect(link).toHaveCount(0);
		await page.keyboard.press('ControlOrMeta+z');
		await expect(link).toHaveText('here');
		await page.getByRole('button', { name: 'Present', exact: true }).click();
		const preview = page.getByRole('region', { name: 'Presentation preview' });
		const presented = preview.getByRole('link', { name: 'here' });
		await expect(presented).toHaveAttribute('title', 'https://example.org/slide');
		await presented.click({ trial: true });
		await expect(bar).toBeHidden();
		await preview.press('Escape');
	});

	async function dragSlideCorner(page: Page, canvas: Locator, corner: 'nw' | 'ne' | 'sw' | 'se', dx: number, dy: number) {
		const handle = canvas.locator(`[data-canvas-resize="${corner}"]`);
		const box = (await handle.boundingBox())!;
		const x = box.x + box.width / 2, y = box.y + box.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x + dx, y + dy, { steps: 5 });
		await page.mouse.up();
	}

	test('Slides background follows the active slide through undo, navigation and presentation', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1840, height: 940 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const background = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id] > rect').first();
		await canvas.getByRole('button', { name: 'Blank', exact: true }).click();
		await page.getByRole('button', { name: 'Show Canvas Properties' }).click();
		await page.getByRole('button', { name: 'Slide background', exact: true }).click();
		const area = page.getByRole('slider', { name: 'Saturation and brightness' });
		await expect(area).toBeFocused();
		const bounds = (await area.boundingBox())!;
		await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
		await page.mouse.down();
		await expect(background).not.toHaveAttribute('fill', '#ffffff');
		await page.keyboard.press('Escape');
		await page.mouse.up();
		await expect(background).toHaveAttribute('fill', '#ffffff');
		const color = page.getByRole('textbox', { name: 'Slide background color', exact: true });
		await color.fill('aadaff');
		await color.press('Enter');
		await color.press('Tab');
		await expect(background).toHaveAttribute('fill', '#aadaff');
		await canvas.press('ControlOrMeta+z');
		await expect(background).toHaveAttribute('fill', '#ffffff');
		await canvas.press('ControlOrMeta+Shift+z');
		await expect(background).toHaveAttribute('fill', '#aadaff');
		await page.getByRole('button', { name: 'Add slide', exact: true }).click();
		await expect(background).toHaveAttribute('fill', '#ffffff');
		await page.getByRole('button', { name: 'Hide Canvas Properties' }).click();
		await canvas.locator('.ash-slide-thumbnail').first().click();
		await expect(background).toHaveAttribute('fill', '#aadaff');
		await page.getByRole('button', { name: 'Present', exact: true }).click();
		await expect(background).toHaveAttribute('fill', '#aadaff');
		await page.keyboard.press('ArrowRight');
		await expect(background).toHaveAttribute('fill', '#ffffff');
		await page.keyboard.press('Escape');
	});

	test('Slides excludes Design tools from keyboard, canvas help and empty page actions', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		await canvas.getByRole('button', { name: 'Blank', exact: true }).click();
		await canvas.press('Alt+F1');
		const help = page.locator('.ash-accessible-view-content');
		await expect(help).toHaveValue(/Add slide/u);
		await expect(help).not.toHaveValue(/Vector editing|Components reuse|Design resources|Publish library|Shift\+A/u);
		await page.keyboard.press('Escape');
		await canvas.press('Shift+F10');
		const menu = page.locator('.ash-artifact-menu:visible');
		await expect(menu.getByRole('menuitem', { name: 'Move slide earlier' })).toBeVisible();
		await expect(menu.getByRole('menuitem', { name: 'Import image' })).toBeVisible();
		await expect(menu).not.toContainText(/Add frame|Create component|Detach instance|Add auto layout|Open design/u);
		await page.keyboard.press('Escape');
		const viewport = canvas.locator('.ash-canvas-viewport');
		const pageShape = viewport.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
		const objects = pageShape.locator(':scope > [data-shape-id]');
		const id = await pageShape.getAttribute('data-shape-id');
		await canvas.press('f');
		await canvas.press('p');
		await viewport.click();
		await canvas.press('Enter');
		await expect(pageShape).toHaveAttribute('data-shape-id', id!);
		await expect(objects).toHaveCount(0);
		await canvas.press('r');
		await viewport.click();
		await expect(objects).toHaveJSProperty('nodeName', 'rect');
		await canvas.press('ControlOrMeta+Shift+l');
		await canvas.press('ControlOrMeta+e');
		await expect(objects).toHaveJSProperty('nodeName', 'rect');
		await canvas.press('Shift+F10');
		await expect(menu.getByRole('menuitem', { name: 'Unlock' })).toBeVisible();
		await expect(menu.getByRole('menuitem', { name: 'Delete' })).toBeDisabled();
		await menu.getByRole('menuitem', { name: 'Unlock' }).click();
		await canvas.press('ControlOrMeta+Alt+k');
		await canvas.press('Shift+a');
		await canvas.press('ControlOrMeta+e');
		await expect(objects).toHaveJSProperty('nodeName', 'rect');
	});

	test('Slides object menu separates page actions and supports clipboard, locking, scaling and shortcuts', async () => {
		const { page, info, context } = browserTests;
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		await canvas.getByRole('button', { name: 'Blank', exact: true }).click();
		await canvas.press('t');
		await canvas.locator('.ash-canvas-viewport').click();
		await expect(canvas.getByRole('textbox', { name: 'Edit text' })).toBeFocused();
		await page.keyboard.type('Selection');
		await page.keyboard.press('Escape');
		const selection = canvas.locator('.ash-canvas-selection.visible rect');
		const handles = canvas.locator('[data-canvas-resize]:visible');
		const open = async () => {
			const box = (await selection.boundingBox())!;
			await page.mouse.click(box.x + 20, box.y + 8, { button: 'right' });
		};
		const item = (name: string) => page.getByRole('menuitem', { name, exact: true });
		const menu = page.locator('.ash-artifact-menu:visible');
		await open();
		await expect(menu).toBeVisible();
		await page.screenshot({ path: info.outputPath('slides-object-menu.png') });
		await expect(menu.getByRole('menuitem')).toHaveCount(12);
		for (const [index, name] of ['Cut', 'Copy', 'Copy link to slide', 'Paste', 'Paste to replace', 'Duplicate', 'Lock', 'Copy properties', 'Bring to front', 'Send to back', 'Scale…', 'Delete'].entries()) {
			await expect(menu.getByRole('menuitem').nth(index)).toHaveAccessibleName(name);
		}
		await expect(item('Paste')).toBeDisabled();
		await item('Copy').click();
		await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Selection');
		// Paste replaces the SVG selection. Compare live geometry with the same stroke-independent measurement.
		const original = await selection.evaluate(rect => {
			const { x, width } = rect.getBoundingClientRect();
			return { x, width };
		});
		await canvas.press('Shift+F10');
		await item('Paste').click();
		await expect.poll(() => selection.evaluateAll(rects => rects[0]?.getBoundingClientRect().x ?? -Infinity)).toBeGreaterThan(original.x);
		const objects = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id] > [data-shape-id]');
		await expect(objects).toHaveCount(2);
		const pasted = (await objects.last().getAttribute('data-shape-id'))!;
		await canvas.press('[');
		await expect(objects.first()).toHaveAttribute('data-shape-id', pasted);
		await canvas.press(']');
		await expect(objects.last()).toHaveAttribute('data-shape-id', pasted);
		await open();
		await item('Lock').click();
		await expect(handles).toHaveCount(0);
		const locked = await selection.boundingBox();
		await canvas.press('ArrowRight');
		await canvas.press('Delete');
		expect(await selection.boundingBox()).toEqual(locked);
		await open();
		await expect(item('Delete')).toBeDisabled();
		await item('Unlock').click();
		await expect(handles).toHaveCount(4);
		await canvas.press('k');
		await expect(page.getByText('Scale selection (%)', { exact: true })).toBeVisible();
		await page.keyboard.type('150');
		await page.keyboard.press('Enter');
		await expect(selection).toHaveAttribute('width', '810');
		await open();
		await item('Copy properties').click();
		await open();
		await item('Paste to replace').click();
		await expect.poll(() => selection.evaluateAll(rects => rects[0]?.getBoundingClientRect().width ?? 0)).toBeCloseTo(original.width, 0);
		await open();
		await item('Paste properties').click();
		await expect(canvas.locator('.ash-slide-text-toolbar')).toContainText('45');
		await expect(selection).toHaveAttribute('width', '540');
		await canvas.press('ControlOrMeta+x');
		await expect(handles).toHaveCount(0);
		await canvas.press('ControlOrMeta+v');
		await expect(handles).toHaveCount(4);
		await open();
		await item('Copy link to slide').click();
		await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/^ash:\/\/artifact\/open\/canvas\/[\da-f-]+\?workspace=.+&slide=[\da-f-]+$/);
		await open();
		await item('Delete').click();
		await expect(handles).toHaveCount(0);
		await canvas.press('Shift+F10');
		await expect(item('Move slide earlier')).toBeVisible();
	});

	test('Slides object clipboard keeps shapes across pages and accepts new clipboard text', async () => {
		const { page, context } = browserTests;
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const blank = canvas.getByRole('button', { name: 'Blank', exact: true });
		const objects = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id] > [data-shape-id]');
		const selection = canvas.locator('.ash-canvas-selection.visible rect');
		await blank.click();
		await canvas.getByRole('toolbar', { name: 'Canvas tools' }).getByRole('button', { name: 'Rectangle', exact: true }).click();
		const id = await objects.first().getAttribute('data-shape-id');
		const x = (await selection.boundingBox())!.x;
		await canvas.press('ControlOrMeta+c');
		await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('rectangle');
		await page.getByRole('button', { name: 'Add slide', exact: true }).click();
		await blank.click();
		await expect(objects).toHaveCount(0);
		await canvas.press('ControlOrMeta+v');
		await expect(objects).toHaveCount(1);
		expect(await objects.first().getAttribute('data-shape-id')).not.toEqual(id);
		await expect(canvas.locator('.ash-slide-shape-toolbar')).toBeVisible();
		expect((await selection.boundingBox())!.x).toBeCloseTo(x, 0);
		await page.evaluate(() => navigator.clipboard.writeText('External text'));
		await canvas.press('ControlOrMeta+v');
		await expect(objects).toHaveCount(2);
		await expect(objects.last()).toContainText('External text');
		await expect(canvas.locator('.ash-slide-text-toolbar')).toBeVisible();
	});

	test('Slides resizes text from its selection corners and preserves the text toolbar and undo', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const handles = canvas.locator('[data-canvas-resize]:visible');
		const selection = canvas.locator('.ash-canvas-selection.visible rect');
		const text = canvas.getByRole('textbox', { name: 'Edit text' });
		const bar = canvas.locator('.ash-slide-text-toolbar');
		const viewport = canvas.locator('.ash-canvas-viewport');
		await canvas.getByRole('button', { name: 'Blank', exact: true }).click();
		await canvas.press('t');
		await viewport.click();
		await expect(text).toBeFocused();
		await page.keyboard.type('Selection');
		await expect(handles).toHaveCount(4);
		const before = (await selection.boundingBox())!;
		await dragSlideCorner(page, canvas, 'nw', -36, -22);
		await expect(text).toBeHidden();
		const after = (await selection.boundingBox())!;
		expect(after.x).toBeCloseTo(before.x - 36, 0);
		expect(after.y).toBeCloseTo(before.y - 22, 0);
		expect(after.width).toBeCloseTo(before.width + 36, 0);
		expect(after.height).toBeCloseTo(before.height + 22, 0);
		await expect(bar.getByRole('button', { name: 'Body 30' })).toBeVisible();
		await expect(canvas.locator('.ash-slide-shape-toolbar')).toBeHidden();
		await canvas.press('ControlOrMeta+z');
		await expect.poll(() => selection.boundingBox()).toEqual(before);
		await canvas.press('ControlOrMeta+Shift+z');
		await expect.poll(() => selection.boundingBox()).toEqual(after);
		await viewport.click({ position: { x: 15, y: 15 } });
		await expect(handles).toHaveCount(0);
		await page.mouse.click(after.x + 30, after.y + 10);
		await expect(handles).toHaveCount(4);
		await dragSlideCorner(page, canvas, 'se', 38, 32);
		const resized = (await selection.boundingBox())!;
		expect(resized.width).toBeCloseTo(after.width + 38, 0);
		expect(resized.height).toBeCloseTo(after.height + 32, 0);
		const tools = (await bar.boundingBox())!;
		expect(tools.y - resized.y - resized.height).toBeCloseTo(8, -1);
		expect(tools.x + tools.width / 2).toBeCloseTo(resized.x + resized.width / 2, -1);
		await canvas.screenshot({ path: info.outputPath('slides-text-resized.png') });
		await page.mouse.dblclick(resized.x + 30, resized.y + 10);
		await expect(text).toHaveText('Selection');
		await expect(text).toHaveCSS('outline-style', 'none');
		await bar.getByRole('button', { name: 'Bold', exact: true }).click();
		await expect(text.locator('span')).toHaveCSS('font-weight', '700');
		expect(await selection.boundingBox()).toEqual(resized);
		await page.keyboard.press('Escape');
		await page.keyboard.down('Shift');
		await dragSlideCorner(page, canvas, 'sw', -42, 0);
		await page.keyboard.up('Shift');
		const proportional = (await selection.boundingBox())!;
		expect(proportional.width).toBeCloseTo(resized.width + 42, 0);
		expect(proportional.height).toBeGreaterThan(resized.height);
		await canvas.press('ControlOrMeta+z');
		await expect.poll(() => selection.boundingBox()).toEqual(resized);
		await page.getByRole('button', { name: 'Present', exact: true }).click();
		await expect(handles).toHaveCount(0);
	});

	test('Slides resizes a table as a group without changing the grid proportions', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		await canvas.getByRole('button', { name: 'Blank', exact: true }).click();
		await canvas.getByRole('button', { name: 'Table', exact: true }).click();
		const selection = canvas.locator('.ash-canvas-selection.visible rect');
		await expect(canvas.locator('[data-canvas-resize]:visible')).toHaveCount(4);
		const before = (await selection.boundingBox())!;
		await dragSlideCorner(page, canvas, 'se', 50, 0);
		const after = (await selection.boundingBox())!;
		expect(after.width).toBeCloseTo(before.width + 50, 0);
		// The screen bounds include a constant selection stroke. Compare the grid geometry itself.
		const ratio = await selection.evaluate(node => Number(node.getAttribute('width')) / Number(node.getAttribute('height')));
		expect(ratio).toBeCloseTo(450 / 180, 6);
		await canvas.press('ControlOrMeta+z');
		await expect.poll(() => selection.boundingBox()).toEqual(before);
	});

	test('Slides resizes a selected shape from each corner and formats it below the selection', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1440, height: 960 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const tools = canvas.getByRole('toolbar', { name: 'Canvas tools' });
		const bar = canvas.locator('.ash-slide-shape-toolbar');
		const slide = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
		const objects = slide.locator(':scope > [data-shape-id]');
		const blank = canvas.getByRole('button', { name: 'Blank', exact: true });
		await blank.click();
		await page.getByRole('button', { name: 'Add slide', exact: true }).click();
		await blank.click();
		const rectangle = tools.getByRole('button', { name: 'Rectangle', exact: true });
		await rectangle.click();
		await expect(canvas.locator('[data-canvas-resize]:visible')).toHaveCount(4);
		await expect(bar.getByRole('toolbar', { name: 'Shape formatting' })).toBeVisible();
		await expectFloatingToolbarLayout(bar);
		const box = (await objects.boundingBox())!;
		const toolbar = (await bar.boundingBox())!;
		expect(toolbar.x + toolbar.width / 2).toBeCloseTo(box.x + box.width / 2, -1);
		expect(toolbar.y - box.y - box.height).toBeGreaterThan(5);
		expect(toolbar.y - box.y - box.height).toBeLessThan(15);
		for (const corner of ['nw', 'ne', 'sw', 'se']) {
			const handle = canvas.locator(`[data-canvas-resize="${corner}"]`);
			const start = (await handle.boundingBox())!;
			const left = corner.endsWith('w'), top = corner.startsWith('n');
			const x = start.x + start.width / 2, y = start.y + start.height / 2;
			expect(x).toBeCloseTo(box.x + (left ? 0 : box.width), 0);
			expect(y).toBeCloseTo(box.y + (top ? 0 : box.height), 0);
			await page.mouse.move(x, y);
			await page.mouse.down();
			await page.mouse.move(x + (left ? -32 : 32), y + (top ? -18 : 18), { steps: 5 });
			await expect(bar).toBeHidden();
			const preview = (await objects.boundingBox())!;
			expect(preview.x).toBeCloseTo(box.x - (left ? 32 : 0), 0);
			expect(preview.y).toBeCloseTo(box.y - (top ? 18 : 0), 0);
			expect(preview.width).toBeCloseTo(box.width + 32, 0);
			expect(preview.height).toBeCloseTo(box.height + 18, 0);
			await page.mouse.up();
			await expect(bar).toBeVisible();
			expect(await objects.boundingBox()).toEqual(preview);
			await canvas.press('ControlOrMeta+z');
			await expect.poll(() => objects.boundingBox()).toEqual(box);
		}
		await bar.getByRole('button', { name: 'Fill', exact: true }).click();
		const value = page.getByRole('textbox', { name: 'Color value', exact: true });
		await value.fill('336699');
		await value.press('Enter');
		await expect(objects).toHaveCSS('fill', 'rgb(51, 102, 153)');
		await rectangle.click();
		await canvas.screenshot({ path: info.outputPath('slides-shape-controls.png') });
		const front = await objects.last().getAttribute('data-shape-id');
		await bar.getByRole('button', { name: 'Layers', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Send to back', exact: true }).click();
		await expect(objects.first()).toHaveAttribute('data-shape-id', front!);
		await bar.getByRole('button', { name: 'Align', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Align left', exact: true }).click();
		expect((await objects.first().boundingBox())!.x).toBeCloseTo((await slide.boundingBox())!.x, 0);
		expect((await bar.boundingBox())!.x).toBeGreaterThanOrEqual((await canvas.locator('.ash-canvas-viewport').boundingBox())!.x);
		await bar.getByRole('button', { name: 'Shape properties' }).click();
		await expect(page.locator('.ash-sessions-design-properties.visible').getByLabel('Width', { exact: true })).toHaveValue('200');
		await bar.getByRole('button', { name: 'Shape properties' }).click();
		await expect.poll(() => objects.last().boundingBox()).toEqual(box);
		const aligned = await objects.first().boundingBox();
		await canvas.locator('[data-canvas-resize="se"]').hover();
		await page.mouse.down();
		await page.mouse.move(box.x + box.width + 40, box.y + box.height + 20);
		await page.keyboard.press('Escape');
		await page.mouse.up();
		expect(await objects.first().boundingBox()).toEqual(aligned);
		await expect(bar).toBeHidden();
		await expect(canvas.locator('[data-canvas-resize]:visible')).toHaveCount(0);
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await expect(bar).toBeVisible();
		await tools.getByRole('button', { name: 'Ask Ash', exact: true }).click();
		await expect(page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor')).toContainText('#336699');
	});

	test('Slides posts comments on the selected shape without opening Ask Ash', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1440, height: 960 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const tools = canvas.getByRole('toolbar', { name: 'Canvas tools' });
		const bar = canvas.getByRole('toolbar', { name: 'Shape formatting' });
		const add = bar.getByRole('button', { name: 'Add comment' });
		const panel = page.getByRole('dialog', { name: 'Comments', exact: true });
		const input = panel.getByRole('textbox', { name: 'Comment text' });
		const post = panel.getByRole('button', { name: 'Post comment' });
		const marker = canvas.getByRole('button', { name: /^Shape comments/ });
		await canvas.getByRole('button', { name: 'Blank', exact: true }).click();
		await tools.getByRole('button', { name: 'Rectangle', exact: true }).click();
		await expect(tools.getByRole('button', { name: 'Ask Ash' }).locator('.ash-icon-chat')).toBeVisible();
		await expect(bar.getByRole('button', { name: /Ask Ash/ })).toHaveCount(0);
		await expect(add.locator('.ash-icon-shape-comment')).toBeVisible();
		await add.click();
		await expect(input).toBeFocused();
		await expect(post).toBeDisabled();
		await input.fill('Keep this square.');
		await input.press('Escape');
		await expect(panel).toBeHidden();
		await expect(marker).toHaveCount(0);
		await add.click();
		await expect(input).toHaveValue('Keep this square.');
		await post.click();
		await expect(panel).toBeHidden();
		await expect(marker).toHaveCount(1);
		await canvas.press('ControlOrMeta+z');
		await expect(marker).toHaveCount(0);
		await canvas.press('ControlOrMeta+Shift+z');
		await expect(marker).toHaveCount(1);
		const before = (await marker.boundingBox())!;
		const box = (await canvas.locator('.ash-canvas-selection.visible rect').boundingBox())!;
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width / 2 - 120, box.y + box.height / 2, { steps: 4 });
		await page.mouse.up();
		expect((await marker.boundingBox())!.x).toBeCloseTo(before.x - 120, 0);
		await tools.getByRole('button', { name: 'Rectangle', exact: true }).click();
		await add.click();
		await expect(panel.getByRole('article')).toHaveCount(0);
		await input.fill('Try a lighter fill.');
		await input.press('Enter');
		await expect(marker).toHaveCount(2);
		await marker.first().click();
		await expect(panel.getByRole('article')).toHaveCount(1);
		await expect(panel.getByRole('article')).toContainText('Keep this square.');
		await canvas.screenshot({ path: info.outputPath('slides-shape-comment.png') });
		await panel.getByRole('button', { name: 'Delete comment' }).click();
		await expect(marker).toHaveCount(1);
		await canvas.press('ControlOrMeta+z');
		await expect(marker).toHaveCount(2);
		await page.getByRole('button', { name: 'Present', exact: true }).click();
		await expect(marker).toHaveCount(0);
		await page.getByRole('region', { name: 'Presentation preview' }).press('Escape');
		await expect(marker).toHaveCount(2);
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		await marker.last().click();
		await expect(panel.getByRole('article')).toContainText('Try a lighter fill.');
		await canvas.screenshot({ path: info.outputPath('slides-comment-contrast.png') });
		await input.fill('Leave the outline.');
		await panel.getByRole('button', { name: 'Reply' }).click();
		await marker.last().click();
		await expect(panel.getByRole('article')).toHaveCount(2);
		await panel.getByRole('button', { name: 'Resolve thread' }).click();
		await expect(marker).toHaveCount(1);
		const choose = async (name: string) => {
			await page.locator('.ash-artifact-editor-header:visible').getByRole('button', { name: 'Comment options' }).click();
			await page.getByRole('menuitem', { name, exact: true }).click();
		};
		await choose('Hide comment pins');
		await expect(marker).toHaveCount(0);
		await choose('Show comment pins');
		await expect(marker).toHaveCount(1);
		await choose('Show all comments');
		await expect(canvas.locator('.ash-canvas-review-page.ash-comment-review-area')).toBeVisible();
		await expect(panel.getByRole('article')).toHaveCount(2);
		await panel.getByRole('button', { name: 'Ask Ash about open comments' }).click();
		const draft = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor');
		await expect(draft).toContainText('Keep this square.');
		await expect(draft).not.toContainText('Try a lighter fill.');
	});

	test('Slides inserts an undoable snapshot from another canvas artifact', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		const quick = new QuickAccess(page);
		await quick.runCommand('sessions.artifacts.open.design');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		await canvas.locator('.ash-design-frame-choices').getByRole('button', { name: 'Desktop' }).click();
		await quick.runCommand('sessions.artifacts.open.slides');
		await page.getByRole('button', { name: 'Blank', exact: true }).click();
		await canvas.getByRole('button', { name: 'Insert media' }).click();
		await page.getByRole('menuitem', { name: 'Artifact', exact: true }).click();
		await expect(quick.items).toHaveCount(1);
		await quick.items.click();
		const snapshot = canvas.locator('.ash-canvas-world image');
		await expect(snapshot).toHaveCount(1);
		await expect(canvas).toBeFocused();
		await expect(canvas.locator('[data-canvas-resize]:visible')).toHaveCount(4);
		const selection = canvas.locator('.ash-canvas-selection.visible rect');
		const before = (await selection.boundingBox())!;
		await dragSlideCorner(page, canvas, 'ne', 32, -24);
		const after = (await selection.boundingBox())!;
		expect(after.width).toBeCloseTo(before.width + 32, 0);
		expect(after.height).toBeCloseTo(before.height + 24, 0);
		await canvas.press('ControlOrMeta+z');
		await expect.poll(() => selection.boundingBox()).toEqual(before);
		await page.keyboard.press('ControlOrMeta+z');
		await expect(snapshot).toHaveCount(0);
	});

	test('Slides video links validate the URL and stay interactive during presentation', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		await page.getByRole('button', { name: 'Blank', exact: true }).click();
		await canvas.getByRole('button', { name: 'Insert media' }).click();
		await page.getByRole('menuitem', { name: 'Embed a video link' }).click();
		const url = page.getByRole('textbox', { name: /Enter a video URL/ });
		await url.fill('example.org');
		await url.press('Enter');
		await expect(page.getByText('Enter an HTTP or HTTPS URL.')).toBeVisible();
		const video = 'https://example.org/video';
		await url.fill(video);
		await url.press('Enter');
		await expect(canvas).toBeFocused();
		await page.getByRole('button', { name: 'Present', exact: true }).click();
		const preview = page.getByRole('region', { name: 'Presentation preview' });
		await expect(preview.getByRole('link', { name: video })).toBeVisible();
		await preview.press('Escape');
		await expect(preview).toBeHidden();
	});

	test('Slides in Chinese supports keyboard navigation and a narrow dark canvas', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1680, height: 820 });
		await page.goto('/sessions.html?multiHost&locale=zh-CN');
		await page.locator('body[data-ready="true"]').waitFor();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
		const canvas = page.getByRole('region', { name: '设计画布' });
		const tools = canvas.getByRole('toolbar', { name: '画布工具' });
		const choices = canvas.getByRole('group', { name: '选择第一张幻灯片的版式。' });
		await expect(choices.locator('.ash-button-label')).toHaveText(['标题', '要点', '图片 + 说明', '空白']);
		await canvas.screenshot({ path: info.outputPath('slides-empty-zh.png') });
		await choices.getByRole('button', { name: '空白', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await tools.getByRole('button', { name: '矩形', exact: true }).click();
		await canvas.getByRole('button', { name: '添加评论', exact: true }).click();
		const comment = page.getByRole('textbox', { name: '评论内容' });
		await comment.fill('这里保留留白。');
		await comment.press('Enter');
		const marker = canvas.getByRole('button', { name: '形状评论（1）' });
		await marker.click();
		await expect(page.getByRole('dialog', { name: '评论' })).toContainText('这里保留留白。');
		await canvas.screenshot({ path: info.outputPath('slides-comment-dark-zh.png') });
		await comment.press('Escape');
		await canvas.press('ControlOrMeta+z');
		await canvas.press('ControlOrMeta+z');
		const trigger = tools.getByRole('button', { name: '形状工具' });
		await trigger.click();
		const grid = page.locator('.ash-slide-shapes');
		await page.keyboard.press('End');
		await expect(grid.getByRole('button', { name: '连接线' })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(grid).toBeHidden();
		await expect(trigger).toBeFocused();
		await page.setViewportSize({ width: 760, height: 540 });
		await expect(tools).toBeInViewport({ ratio: 1 });
		await expect.poll(() => tools.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
		const actions = page.locator('.ash-editor-group-header .ash-artifact-editor-header .ash-toolbar');
		await expect(actions).toBeInViewport({ ratio: 1 });
		await expect.poll(() => actions.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
		await page.screenshot({ path: info.outputPath('slides-narrow.png') });
		await expect(actions.getByRole('button', { name: '演示', exact: true })).toBeInViewport({ ratio: 1 });
		const thumbnails = canvas.locator('.ash-slide-thumbnails');
		await expect(thumbnails).toBeHidden();
		const view = actions.getByRole('button', { name: '视图' });
		const toggle = page.getByRole('menuitemcheckbox', { name: '幻灯片缩略图' });
		const handle = canvas.locator('.ash-index-rail summary');
		await view.click();
		await expect(toggle).toHaveAttribute('aria-checked', 'false');
		await toggle.click();
		await expect(thumbnails).toBeVisible();
		await expect(actions.getByRole('combobox')).toHaveCount(0);
		await expect(handle).toBeHidden();
		await actions.getByRole('button', { name: '更多操作', exact: true }).click();
		await expect(page.getByRole('menuitem', { name: '打开文档', exact: true })).toBeVisible();
		await expect(page.getByRole('menuitem', { name: '页面', exact: true })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await view.click();
		await expect(toggle).toHaveAttribute('aria-checked', 'true');
		await toggle.click();
		await expect(handle).toBeInViewport({ ratio: 1 });
		await expect(actions.getByRole('combobox')).toHaveCount(0);
		await handle.hover();
		await expect(thumbnails).toBeVisible();
		await expect(thumbnails.locator('button')).toHaveCount(1);
		await expect(tools).toBeInViewport({ ratio: 1 });
		await expect.poll(() => canvas.locator('.ash-canvas-viewport').evaluate(viewport => {
			const area = viewport.getBoundingClientRect();
			const page = viewport.querySelector('.ash-sessions-design-shapes > svg[data-shape-id]')!.getBoundingClientRect();
			return page.width > 0 && page.left > area.left && page.right < area.right && page.top > area.top && page.bottom < area.bottom;
		})).toBe(true);
	});

	test('Desktop details follow Slides and Design tabs and retain the same host while floating', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await page.locator('body[data-ready="true"]').waitFor();
		const commands = new QuickAccess(page);
		const bar = page.locator('.ash-desktop-auxiliarybar');
		await commands.runCommand('sessions.artifacts.open.slides');
		await commands.runCommand('sessions.artifacts.toggleDetails');
		const slides = bar.locator('[data-view-id="workbench.sessions.auxiliaryBar.slidesProperties.view"]');
		await expect(slides).toBeVisible();
		const owner = await bar.elementHandle();
		await commands.runCommand('sessions.artifacts.open.design');
		await expect(slides).toBeHidden();
		await commands.runCommand('sessions.artifacts.toggleDetails');
		await expect(bar.locator('[data-view-id="workbench.sessions.auxiliaryBar.designProperties.view"]')).toBeVisible();
		await page.locator('[data-part="titlebar"]').getByRole('tab', { name: /slide/i }).click();
		await expect(slides).toBeVisible();
		const position = (value: string) => page.evaluate(value => window.ashSessionsIntegration.updateConfiguration('sessions.detailsPosition', value), value);
		await position('floating');
		const floating = page.locator('.ash-floating-details');
		await expect(floating.locator('.ash-desktop-auxiliarybar')).toBeVisible();
		const handle = floating.locator('.ash-floating-details-header > button').first();
		const start = (await floating.boundingBox())!;
		await handle.press('ArrowLeft');
		expect((await floating.boundingBox())!.x).toBe(start.x - 10);
		await handle.press('Home');
		expect((await floating.boundingBox())!.x).toBe(start.x);
		await page.mouse.move(start.x, start.y + 100);
		await page.mouse.down();
		await page.mouse.move(start.x - 40, start.y + 100, { steps: 4 });
		await page.mouse.up();
		const resized = (await floating.boundingBox())!;
		expect(resized.width).toBe(start.width + 40);
		expect(resized.x + resized.width).toBe(start.x + start.width);
		const pin = floating.getByRole('button', { name: 'Keep panel expanded' });
		await pin.click();
		await page.mouse.move(0, 0);
		await handle.evaluate(node => (node.ownerDocument.activeElement as HTMLElement)?.blur());
		await expect(floating).toHaveCSS('height', '32px');
		await pin.click();
		await expect(pin).toHaveAttribute('aria-pressed', 'true');
		await position('right');
		await expect(floating).toHaveCount(0);
		await expect(slides).toBeVisible();
		expect(await bar.evaluate((node, previous) => node === previous, owner)).toBe(true);
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await expect(bar).toBeHidden();
		const switcher = page.locator('.ash-window-mode-control');
		await switcher.getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await commands.runCommand('workbench.action.agentSessions.newFileTab');
		await expect(bar.locator('.ash-sessions-files-view')).toBeVisible();
		expect(await bar.evaluate((node, previous) => node === previous, owner)).toBe(true);
		await switcher.getByRole('button', { name: 'Ash', exact: true }).click();
		await commands.runCommand('sessions.artifacts.open.slides');
		await expect(slides).toBeVisible();
		await expect(bar.locator('.ash-sessions-files-view')).toBeHidden();
	});

	test('Files and Changes share a titlebar tab list and keep their commands in the editor', async function () {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();

		const titlebar = page.locator('[data-part="titlebar"]');
		const editor = page.locator('[data-part="editor"]');
		const strip = titlebar.locator('.ash-sessions-titlebar-editor-region');
		const files = strip.getByRole('tab', { name: 'Files', exact: true });
		const changes = strip.getByRole('tab', { name: /^Changes\b/u });
		for (const id of ['togglePanel', 'toggleChanges', 'toggleBrowser', 'toggleFiles']) {
			await expect(titlebar.locator(`[data-action-id="ash.sessions.${id}"]`)).toHaveCount(0);
		}
		await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
		await expect(files).toHaveAttribute('aria-selected', 'true');
		const addButton = strip.locator('.ash-editor-add-tab').getByRole('button');
		await addButton.hover();
		const addBounds = (await addButton.boundingBox())!;
		const tabBounds = (await files.boundingBox())!;
		expect(tabBounds.height).toBe(32);
		expect(tabBounds.y + tabBounds.height / 2).toBe(addBounds.y + addBounds.height / 2);
		const details = page.locator('.ash-desktop-auxiliarybar');
		await expect(details.locator('.ash-sessions-files-view')).toBeVisible();
		const detailsOwner = await details.elementHandle();
		await expect(editor).toHaveCSS('outline-style', 'none');
		await expect(editor).toHaveCSS('border-radius', '0px');
		const emptyFileEditor = editor.locator('.ash-empty-file-editor');
		await expect(emptyFileEditor.getByRole('button', { name: 'Search Session Files', exact: true })).toBeVisible();
		await expect(emptyFileEditor.getByRole('button', { name: 'New File', exact: true })).toBeVisible();
		const search = emptyFileEditor.getByRole('textbox', { name: 'Search files', exact: true });
		const searchField = emptyFileEditor.locator('.ash-empty-file-editor-search > .ash-input-box');
		const searchIcon = searchField.locator('[data-ash-icon-id="search-large"]');
		await expect(searchField).toHaveCSS('border-radius', '8px');
		await expect(searchIcon).toBeVisible();
		await expect(searchIcon).toHaveAttribute('aria-hidden', 'true');
		await page.screenshot({ path: browserTests.info.outputPath('files-search.png') });
		await search.click();
		const fieldBounds = (await searchField.boundingBox())!;
		const iconBounds = await searchIcon.boundingBox();
		const focusBorder = await searchField.evaluate(element => getComputedStyle(element).borderTopColor);
		await page.keyboard.type('fixture');
		const picker = page.locator('.ash-quick-pick.anchored');
		const pickerInput = picker.getByRole('combobox', { name: 'Search files', exact: true });
		await expect(pickerInput).toBeFocused();
		await expect(pickerInput).toHaveValue('fixture');
		const pickerField = picker.locator('.ash-quick-pick-input');
		const pickerIcon = pickerField.locator('[data-ash-icon-id="search-large"]');
		await expect(pickerIcon).toBeVisible();
		await expect(pickerField).toHaveCSS('border-top-color', focusBorder);
		expect(await pickerField.boundingBox()).toEqual(fieldBounds);
		expect(await pickerIcon.boundingBox()).toEqual(iconBounds);
		const resultsBounds = (await picker.locator('.ash-quick-pick-attached-results').boundingBox())!;
		expect(resultsBounds.x).toBe(fieldBounds.x);
		expect(resultsBounds.width).toBe(fieldBounds.width);
		expect(resultsBounds.y).toBe(fieldBounds.y + fieldBounds.height);
		await page.keyboard.press('Escape');
		await expect(search).toBeFocused();
		await expect(search).toHaveValue('');
		await expect(searchIcon).toBeVisible();
		const group = editor.locator('.ash-editor-group:visible');
		const owner = await group.elementHandle();
		const editorBounds = await editor.boundingBox();
		await strip.getByRole('button', { name: 'Add Tab', exact: true }).press('Enter');
		await page.getByRole('menuitem', { name: 'Changes', exact: true }).click();
		await expect(changes).toHaveAttribute('aria-selected', 'true');
		await expect(files).toHaveAttribute('aria-selected', 'false');
		await expect(group.locator('.ash-session-changes-editor')).toBeVisible();
		await expect(details).toBeHidden();
		await expect(details.locator('.ash-sessions-files-view')).toBeHidden();
		expect(await details.evaluate((node, previous) => node === previous, detailsOwner)).toBe(true);
		const changesPicker = group.locator('[data-action-id="chatEditing.versionsPicker"] button');
		await expect(changesPicker).toHaveAccessibleName(/^All Changes/);
		await changesPicker.click();
		const scopes = page.getByRole('combobox', { name: 'Choose changes to show' });
		await expect(scopes).toBeVisible();
		await expect(page.getByText('Changes from Turn', { exact: true })).toBeVisible();
		await scopes.press('Escape');
		await expect(scopes).toBeHidden();
		await expect(group.locator('[data-action-id="ash.sessions.changes.toggleCollapseAll"]')).toHaveCount(0);
		await expect(titlebar.locator('[data-action-id="chatEditing.versionsPicker"]')).toHaveCount(0);
		const runReview = group.getByRole('button', { name: 'Run Code Review', exact: true });
		await expect(runReview).toBeVisible();
		await expect(titlebar.getByRole('button', { name: 'Run Code Review', exact: true })).toHaveCount(0);
		expect(await editor.boundingBox()).toEqual(editorBounds);
		await files.click();
		await expect(editor.locator('.ash-sessions-files-view')).toBeVisible();
		await expect(group.locator('.ash-session-changes-editor')).toBeHidden();
		await expect(runReview).toHaveCount(0);
		await expect(changes).toBeVisible();
		expect(await editor.boundingBox()).toEqual(editorBounds);
		expect(await group.evaluate((node, previous) => node === previous, owner)).toBe(true);

		await emptyFileEditor.getByRole('button', { name: 'Search Session Files', exact: true }).click();
		const sessionSearch = page.getByRole('dialog').getByRole('combobox', { name: 'Search files', exact: true });
		await expect(sessionSearch).toBeFocused();
		const otherSession = page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host B', exact: true });
		await otherSession.evaluate(button => (button as HTMLButtonElement).click());
		await expect(sessionSearch).toBeHidden();
		await expect(otherSession).toHaveAttribute('aria-current', 'page');
	});

	test('Code window actions stay beside the conversation when the editor area is empty', async function () {
		const { page } = browserTests;
		await page.setViewportSize({ width: 962, height: 1123 });
		await page.goto('/sessions.html?multiHost&emptyEditorArea');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();

		const titlebar = page.locator('[data-part="titlebar"]');
		const tools = titlebar.getByRole('toolbar', { name: 'Session actions', exact: true });
		const editor = page.locator('[data-part="editor"]');
		await titlebar.locator('[data-action-id="ash.sessions.toggleSidebar"] button').click();
		await page.evaluate(() => window.ashSessionsIntegration.showEmptyEditorArea!());
		await expect(editor).toBeVisible();
		await expect(editor.locator('.ash-editor-group:visible')).toHaveCount(1);
		await expect(editor.locator('[data-editor-tool]:visible')).toHaveCount(0);
		await expect(titlebar.locator('[data-editor-tool]')).toHaveCount(0);
		await expect(tools.getByRole('button', { name: 'Toggle session information', exact: true })).toBeVisible();
		await expect.poll(async () => {
			const actions = (await tools.boundingBox())!;
			const split = (await editor.boundingBox())!;
			return split.x - actions.x - actions.width;
		}).toBeGreaterThanOrEqual(0);
		await new QuickAccess(page).runCommand('workbench.agentSessions.action.viewChanges');
		await expect(editor.locator('.ash-session-changes-editor')).toBeVisible();
	});

	async function openChangesWithFiles(page: Page, options: { actions?: boolean; long?: boolean; } = {}) {
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost&changesMenu' + (options.long ? '=long' : '') + (options.actions ? '&changesActions' : ''));
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await new QuickAccess(page).runCommand('workbench.agentSessions.action.viewChanges');
		await expect(page.locator('.ash-session-changes-editor')).toBeVisible();
		const header = page.locator('.ash-editor-group-header:visible');
		const comparison = page.locator('.ash-session-changes-editor .stanza-multi-diff-editor');
		await expect(comparison).toBeVisible();
		const more = header.getByRole('button', { name: 'More Actions', exact: true });
		const toggleFiles = header.locator('[data-action-id="ash.sessions.changes.toggleCollapseAll"] button');
		return { header, comparison, more, toggleFiles };
	}

	test('Changes switches PR actions between hosts even with no file changes', async function () {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost&changesPR&inboxMergeReady');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const tasks = page.locator('.ash-sessions-list:visible');
		await tasks.getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await new QuickAccess(page).runCommand('workbench.agentSessions.action.viewChanges');
		const bar = page.locator('.ash-editor-group-header:visible .ash-changes-actions-bar');
		const create = bar.getByRole('button', { name: 'Create pull request', exact: true });
		await create.press('Enter');
		const form = page.getByRole('dialog', { name: 'Create pull request' });
		await expect(form.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('feature');
		const actions = form.getByRole('button', { name: 'Pull request action', exact: true });
		await expect(actions.locator('.ash-icon-chevron-down-micro')).toHaveCSS('font-size', '8px');
		await page.keyboard.press('Escape');
		await expect(create).toBeFocused();
		const other = tasks.getByRole('button', { name: /^Task from Host B(?:\.|$)/u });
		await other.click();
		await expect(other).toHaveAttribute('aria-current', 'page');
		await new QuickAccess(page).runCommand('workbench.agentSessions.action.viewChanges');
		await expect(bar).toBeVisible();
		await bar.getByRole('button', { name: 'Pull request actions for team/repo #7' }).click();
		const panel = page.getByRole('dialog', { name: 'team/repo #7' });
		await expect(panel).toBeVisible();
		await expect(create).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(panel).toBeHidden();
	});

	test('Changes action bar opens the commit picker from the keyboard and recovers after cancellation', async () => {
		const { page } = browserTests;
		const { header, more } = await openChangesWithFiles(page, { actions: true });
		const bar = header.locator('.ash-changes-actions-bar');
		const preview = bar.getByRole('button', { name: 'Preview commit…' });
		await expect(preview).toBeVisible();
		await expect(more).toBeVisible();
		await preview.press('Enter');
		const picker = page.getByPlaceholder('Choose files for the commit');
		await expect(picker).toBeVisible();
		await expect(preview).toBeDisabled();
		await expect(bar).toHaveAttribute('aria-busy', 'true');
		await picker.press('Escape');
		await expect(preview).toBeEnabled();
		await expect(bar).toHaveAttribute('aria-busy', 'false');
		await more.click();
		await expect(page.getByRole('menuitem', { name: 'Preview commit…' })).toHaveCount(0);
	});

	for (const scale of [1.2, 1.25, 1.5, 1.75]) suite(`Agent Window icons at ${scale * 100}%`, () => {
		browserTests.use({ deviceScaleFactor: scale });

		test('the toolbar and the labeled sidebar keep their painted glyphs centered', async () => {
			const { page } = browserTests;
			const { toggleFiles, more } = await openChangesWithFiles(page);
			await expect(toggleFiles).toHaveCSS('width', '28px');
			const add = page.getByRole('button', { name: 'New Session', exact: true }).locator('.ash-icon-label-icon');
			await expect(add).toHaveCSS('width', '24px');
			await expectActivityGlyph(toggleFiles.locator('.ash-icon-collapse-files'), 20);
			await expectCenteredIcon(add);
			await expectCenteredIcon(more);
			for (const offset of [0, 1, 2, 3]) await expectCenteredIcon(toggleFiles, offset);
			await toggleFiles.press('Enter');
			await expectActivityGlyph(toggleFiles.locator('.ash-icon-expand-files'), 20);
			await expectCenteredIcon(toggleFiles);
		});
	});

	test('Changes keeps its file list and scroll position across a side panel toggle', async () => {
		const { page } = browserTests;
		const { comparison, toggleFiles } = await openChangesWithFiles(page, { long: true });
		await toggleFiles.click();
		await expect(toggleFiles).toHaveAccessibleName('Expand All Files');
		const viewport = await comparison.elementHandle();
		await comparison.evaluate(element => { element.scrollTop = 144; });
		const scrollTop = () => comparison.evaluate(element => element.scrollTop);
		await expect.poll(scrollTop).toBe(144);
		const toggle = page.getByRole('button', { name: 'Toggle Side Panel', exact: true });
		await toggle.click();
		await expect(comparison).toBeHidden();
		await toggle.click();
		await expect(comparison).toBeVisible();
		await expect(toggleFiles).toHaveAccessibleName('Expand All Files');
		expect(await comparison.evaluate((element, previous) => element === previous, viewport)).toBe(true);
		await expect.poll(scrollTop).toBe(144);
	});

	test('Changes toolbar follows file folding and keeps keyboard focus on the next action', async () => {
		const { page } = browserTests;
		const { comparison, toggleFiles } = await openChangesWithFiles(page);
		const headers = comparison.locator('.stanza-multi-diff-editor-header-toggle');
		const collapsed = comparison.locator('.stanza-multi-diff-editor-section.collapsed');
		await expect(toggleFiles).toHaveAccessibleName('Collapse All Files');
		await expect(toggleFiles.locator('.ash-icon-collapse-files')).toHaveCSS('font-size', '20px');
		const bounds = await toggleFiles.boundingBox();
		await toggleFiles.press('Enter');
		await expect(collapsed).toHaveCount(4);
		await expect(toggleFiles).toBeFocused();
		await expect(toggleFiles).toHaveAccessibleName('Expand All Files');
		await expect(toggleFiles.locator('.ash-icon-expand-files')).toHaveCSS('font-size', '20px');
		expect(await toggleFiles.boundingBox()).toEqual(bounds);
		await toggleFiles.hover();
		await expect(page.getByRole('tooltip')).toHaveText('Expand All Files');
		await headers.first().click();
		await expect(collapsed).toHaveCount(3);
		await expect(toggleFiles).toHaveAccessibleName('Collapse All Files');
		await toggleFiles.click();
		await expect(collapsed).toHaveCount(4);
		await toggleFiles.press('Space');
		await expect(collapsed).toHaveCount(0);
		await expect(toggleFiles).toBeFocused();
		await expect(toggleFiles).toHaveAccessibleName('Collapse All Files');
	});

	test('Changes More Actions keeps the file position submenu during diagonal travel across other commands', async () => {
		const { page } = browserTests;
		const { more } = await openChangesWithFiles(page);
		await more.click();
		const menu = page.getByRole('menu').filter({ hasText: 'File List Position' });
		const trigger = menu.getByRole('menuitem', { name: 'File List Position' });
		await trigger.hover();
		const destination = page.locator('[data-action-id^="ash.sessions.changes.fileListPosition."] button').last();
		await expect(destination).toBeVisible();
		const row = (await trigger.boundingBox())!;
		const item = (await destination.boundingBox())!;
		const startX = row.x + row.width / 2;
		const startY = row.y + row.height / 2;
		const endX = item.x < row.x ? item.x + item.width - 6 : item.x + 6;
		const endY = item.y + item.height / 2;
		await page.clock.install();
		await page.clock.pauseAt(new Date());
		for (const step of [0.3, 0.55, 0.8]) {
			await page.mouse.move(startX + (endX - startX) * step, startY + (endY - startY) * step);
			await page.clock.runFor(40);
			await expect(menu.locator('.focused')).toContainText('File List Position');
			await expect(menu).toBeFocused();
		}
		await page.mouse.move(endX, endY);
		await page.clock.runFor(300);
		await expect(trigger).toHaveAttribute('aria-expanded', 'true');
		await expect(destination).toBeFocused();
	});

	test('Changes More Actions switches submenus without moving focus through intermediate rows', async () => {
		const { page } = browserTests;
		const { more } = await openChangesWithFiles(page);
		await more.click();
		const menu = page.getByRole('menu').filter({ hasText: 'File List Position' });
		const trigger = menu.locator('.ash-submenu-trigger').filter({ hasText: 'File List Position' });
		const idleBackground = await trigger.evaluate(button => getComputedStyle(button).backgroundColor);
		await menu.getByText('File List Position', { exact: true }).hover();
		await expect(page.getByRole('menuitemcheckbox', { name: 'Right', exact: true })).toBeVisible();
		await expect(trigger).not.toHaveCSS('background-color', idleBackground);
		const divider = (await menu.locator('.ash-action-view-item-separator').first().boundingBox())!;
		await page.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 2);
		await expect(trigger).toHaveCSS('background-color', idleBackground);
		await expect(trigger).toHaveAttribute('aria-expanded', 'true');
		const siblings = await menu.locator('.ash-submenu-trigger').filter({ hasNotText: 'File List Position' }).all();
		expect(siblings.length).toBeGreaterThan(0);
		for (const target of [...siblings, trigger]) {
			await menu.getByText('Find in Changes', { exact: true }).hover();
			await expect(menu.locator('.focused')).toContainText('Find in Changes');
			await target.hover();
			await expect(target).toHaveAttribute('aria-expanded', 'true');
			await expect(menu.locator('.focused > [aria-expanded="true"]')).toHaveCount(1);
			await expect(page.getByRole('menu')).toHaveCount(2);
			await expect(menu).toBeFocused();
		}
		await page.keyboard.press('ArrowDown');
		await expect(menu.locator('.focused')).toContainText('Find in Changes');
		await expect(page.getByRole('menu')).toHaveCount(1);
	});

	test('Changes More Actions exposes file navigation, comparison settings and reload', async function () {
		const { page } = browserTests;
		const { header, comparison, more, toggleFiles } = await openChangesWithFiles(page);
		await more.click();
		const menu = page.getByRole('menu');
		const fileActions = comparison.locator('.stanza-multi-diff-editor-file-actions').first().getByRole('button');
		await expect(fileActions).toHaveCount(3);
		for (const button of await fileActions.all()) {
			await expect(button).toHaveCSS('width', '24px');
			await expect(button).toHaveCSS('height', '24px');
		}
		const centerX = (button: Locator) => button.evaluate(element => {
			const rect = element.getBoundingClientRect();
			return rect.x + rect.width / 2;
		});
		expect(await centerX(fileActions.last())).toBe(await centerX(more));
		await expect(menu.getByText(/^(Collapse|Expand) All Files$/)).toHaveCount(0);
		const showFileList = menu.getByRole('menuitemcheckbox', { name: 'Show File List', exact: true });
		const shortcut = showFileList.locator('.ash-menu-keybinding');
		const check = showFileList.locator('.ash-menu-trailing-check > .ash-icon');
		await expect(showFileList).not.toBeChecked();
		await expect(check).toBeHidden();
		await expect(shortcut).toHaveText(process.platform === 'darwin' ? '⇧⌘Y' : 'Ctrl+Shift+Y');
		for (const label of ['Go to File', 'File List Position', 'Find in Changes', 'Diff View', 'Word Wrap', 'Hide Whitespace Changes', 'More Settings', 'Reload']) {
			await expect(menu.getByText(label, { exact: true })).toBeVisible();
		}
		const contentRight = await menu.getByRole('separator').first().evaluate(element => element.getBoundingClientRect().right);
		const positionTrigger = menu.getByRole('menuitem', { name: 'File List Position', exact: true });
		const hint = positionTrigger.locator('.ash-menu-hint');
		await expect(hint).toHaveText('Right');
		await expect(positionTrigger).toHaveAccessibleDescription('Right');
		const valueBounds = (await hint.boundingBox())!;
		const arrow = (await positionTrigger.locator('.ash-submenu-indicator').boundingBox())!;
		expect(arrow.width).toBe(16);
		expect(arrow.x + arrow.width).toBeCloseTo(contentRight + 4, 0);
		expect(arrow.x - valueBounds.x - valueBounds.width).toBeCloseTo(8, 0);
		await expect(menu.getByRole('menuitem', { name: 'More Settings' }).locator('.ash-menu-hint')).toHaveCount(0);
		const expectAlignedShortcuts = async () => {
			const edges = await menu.locator('.ash-menu-keybinding').evaluateAll(labels => labels.map(label => label.getBoundingClientRect().right));
			expect(edges).toHaveLength(3);
			for (const edge of edges) expect(edge).toBeCloseTo(contentRight, 0);
		};
		await expectAlignedShortcuts();
		const wrap = page.getByRole('menuitemcheckbox', { name: 'Word Wrap', exact: true });
		await expect(wrap).not.toBeChecked();
		await wrap.click();
		await expect(comparison).toHaveClass(/word-wrapped/);
		await more.click();
		await expect(wrap).toBeChecked();
		const wrapCheck = (await wrap.locator('.ash-menu-trailing-check').boundingBox())!;
		expect(wrapCheck.width).toBe(20);
		expect(wrapCheck.x + wrapCheck.width).toBeCloseTo(contentRight + 4, 0);
		await menu.getByText('More Settings', { exact: true }).hover();
		for (const label of ['Group Files by Folder', 'Separate Test, Build, and Generated Files', 'Highlight Changed Words']) {
			await expect(menu.getByText(label, { exact: true })).toBeVisible();
		}
		await menu.getByText('Separate Test, Build, and Generated Files', { exact: true }).click();
		const choose = async (label: string) => {
			await more.click();
			await menu.getByText(label, { exact: true }).click();
		};
		const diffView = menu.getByText('Diff View', { exact: true });
		const sideBySide = page.getByRole('menuitemcheckbox', { name: 'Side by Side', exact: true });
		await more.click();
		await diffView.hover();
		await sideBySide.click();
		await expect(comparison.locator('.stanza-diff-editor, .ash-diff-review-preview').first()).not.toHaveClass(/\binline(?:-view)?\b/);
		await more.click();
		await diffView.hover();
		await expect(sideBySide).toBeChecked();
		const whitespace = page.getByRole('menuitemcheckbox', { name: 'Hide Whitespace Changes', exact: true });
		const wasHidden = await whitespace.isChecked();
		await whitespace.click();
		await more.click();
		await expect(whitespace).toBeChecked({ checked: !wasHidden });
		await menu.getByText('More Settings', { exact: true }).hover();
		const highlight = page.getByRole('menuitemcheckbox', { name: 'Highlight Changed Words', exact: true });
		await expect(highlight).toBeChecked();
		await highlight.click();
		await more.click();
		await menu.getByText('More Settings', { exact: true }).hover();
		await expect(highlight).not.toBeChecked();
		await menu.getByText('Group Files by Folder', { exact: true }).click();
		const toggleSelector = '[data-action-id="ash.sessions.changes.showFileList"] button';
		const toggleList = header.locator(toggleSelector);
		await choose('Show File List');
		const list = page.locator('.ash-session-changes-editor .ash-multi-diff-file-list');
		await expect(list).toBeVisible();
		await expect(toggleList).toHaveAttribute('aria-pressed', 'true');
		await expect.poll(async () => (await list.boundingBox())!.x > (await comparison.boundingBox())!.x).toBe(true);
		await expect(page.locator('[data-part="titlebar"]').locator(toggleSelector)).toHaveCount(0);
		await expect(toggleList).toBeVisible();
		await expect(toggleList).toHaveAccessibleName('Toggle File List');
		await comparison.hover();
		await toggleList.hover();
		await expect(page.getByRole('tooltip')).toHaveAccessibleName(/Toggle File List.*Shift.*Y/i);
		await more.click();
		await expect(showFileList).toBeChecked();
		await expect(check).toBeVisible();
		const checkBounds = (await check.boundingBox())!;
		const labelBounds = (await showFileList.locator('.ash-button-label').boundingBox())!;
		const keys = (await shortcut.locator('kbd').boundingBox())!;
		expect(checkBounds.x - labelBounds.x - labelBounds.width).toBeGreaterThanOrEqual(24);
		expect(keys.x - checkBounds.x - checkBounds.width).toBeCloseTo(8, 0);
		await expectAlignedShortcuts();
		await page.keyboard.press('Escape');
		const listBounds = (await toggleList.boundingBox())!;
		const filesBounds = (await toggleFiles.boundingBox())!;
		const moreBounds = (await more.boundingBox())!;
		const gap = filesBounds.x - listBounds.x - listBounds.width;
		expect(gap).toBeGreaterThanOrEqual(0);
		expect(gap).toBeLessThan(16);
		expect(filesBounds).toEqual({ ...listBounds, x: moreBounds.x - listBounds.width - gap });
		expect(filesBounds.y + filesBounds.height / 2).toBe(moreBounds.y + moreBounds.height / 2);
		await toggleList.click();
		await expect(list).toBeHidden();
		await toggleList.click();
		await expect(list).toBeVisible();
		await expect(list.locator('.ash-tree')).toHaveAttribute('data-file-list-mode', 'tree');
		for (const category of ['Tests', 'Build', 'Generated']) await expect(list.getByText(category, { exact: true })).toBeAttached();
		const positionList = async (position: 'Left' | 'Right' | 'Top' | 'Bottom' | 'Floating') => {
			await more.click();
			await positionTrigger.hover();
			const positions = menu.filter({ has: page.getByRole('menuitemcheckbox', { name: 'Left', exact: true }) });
			await expect(positions.getByRole('menuitemcheckbox', { checked: true })).toHaveAccessibleName(await hint.innerText());
			await expect(positions.getByText('Automatic', { exact: true })).toHaveCount(0);
			await positions.getByRole('menuitemcheckbox', { name: position, exact: true }).click();
			await expect(toggleList).toHaveCount(1);
			const host = position === 'Left' ? '.ash-editor-header-primary' : '.ash-editor-title-actions';
			await expect(header.locator(host).locator(toggleSelector)).toBeVisible();
			expect(await centerX(more) - await centerX(toggleFiles)).toBe(moreBounds.x - filesBounds.x);
		};
		await page.setViewportSize({ width: 1152, height: 900 });
		const changesEditor = page.locator('.ash-session-changes-editor:visible');
		await expect.poll(async () => (await changesEditor.boundingBox())!.width).toBeLessThan(480);
		for (const side of ['Left', 'Right'] as const) {
			await positionList(side);
			const filesBox = (await list.boundingBox())!;
			const diffBox = (await comparison.boundingBox())!;
			expect(filesBox.y).toBe(diffBox.y);
			expect(filesBox.x < diffBox.x).toBe(side === 'Left');
			expect(diffBox.width).toBeGreaterThan(0);
			expect(filesBox.width + diffBox.width).toBeLessThanOrEqual((await changesEditor.boundingBox())!.width);
			if (side === 'Left') {
				const scope = header.locator('[data-action-id="chatEditing.versionsPicker"]');
				await expect(toggleList).toHaveAttribute('aria-pressed', 'true');
				const left = (await toggleList.boundingBox())!;
				expect(left.x + left.width).toBeLessThanOrEqual((await scope.boundingBox())!.x);
				await toggleList.click();
				await expect(list).toBeHidden();
				await expect(toggleList).toHaveAttribute('aria-pressed', 'false');
				expect((await toggleList.boundingBox())!.x).toBe(left.x);
				await toggleList.click();
				await expect(list).toBeVisible();
			}
		}
		await positionList('Bottom');
		await expect.poll(async () => (await list.boundingBox())!.y > (await comparison.boundingBox())!.y).toBe(true);
		await positionList('Floating');
		const floating = changesEditor.locator('.ash-floating-details');
		await expect(floating.locator('.ash-multi-diff-file-list')).toBeVisible();
		const handle = floating.getByRole('button', { name: 'Changes', exact: true });
		await expect(handle.locator('[data-ash-icon-id="diff-changes"]')).toBeVisible();
		const content = floating.locator('.ash-floating-file-list');
		await expect(content).toHaveCSS('border-bottom-left-radius', '12px');
		await expect(content).toHaveCSS('border-bottom-right-radius', '12px');
		await expect(content).toHaveCSS('overflow', 'clip');
		const start = (await floating.boundingBox())!;
		const bounds = (await changesEditor.boundingBox())!;
		expect(start.x).toBeGreaterThanOrEqual(bounds.x);
		expect(start.y).toBeGreaterThanOrEqual(bounds.y);
		expect(start.x + start.width).toBeLessThanOrEqual(bounds.x + bounds.width);
		expect(start.y + start.height).toBeLessThanOrEqual(bounds.y + bounds.height);
		await handle.press('ArrowLeft');
		expect((await floating.boundingBox())!.x).toBe(start.x - 10);
		const fullDiff = await comparison.boundingBox();
		await toggleList.click();
		await expect(floating).toHaveCount(0);
		expect(await comparison.boundingBox()).toEqual(fullDiff);
		await toggleList.click();
		await expect(floating).toBeVisible();
		await page.setViewportSize({ width: 1440, height: 900 });
		await positionList('Top');
		await expect(floating).toHaveCount(0);
		await expect.poll(async () => (await list.boundingBox())!.y < (await comparison.boundingBox())!.y).toBe(true);
		await toggleFiles.click();
		const first = comparison.locator('.stanza-multi-diff-editor-section').first();
		await expect(first).toHaveClass(/collapsed/);
		await expect(toggleFiles).toHaveAccessibleName('Expand All Files');
		await toggleFiles.click();
		await expect(first).not.toHaveClass(/collapsed/);
		await expect(toggleFiles).toHaveAccessibleName('Collapse All Files');
		await choose('Find in Changes');
		const find = page.getByRole('combobox', { name: 'Find in Changes', exact: true });
		await find.fill('old value test');
		await expect(page.getByRole('option').filter({ hasText: 'old value test/app.test.ts' })).toBeVisible();
		await find.press('Enter');
		await expect(find).toBeHidden();
		await choose('Go to File');
		const files = page.getByRole('combobox', { name: 'Go to File', exact: true });
		await files.fill('build/task');
		await files.press('Enter');
		await expect(files).toBeHidden();
		await choose('Reload');
		await expect(comparison).toBeVisible();
		await expect(comparison).toHaveClass(/word-wrapped/);
		await comparison.press('ControlOrMeta+Shift+y');
		await expect(list).toBeHidden();
		await comparison.press('ControlOrMeta+p');
		await expect(files).toBeVisible();
		await files.press('Escape');
		await comparison.press('ControlOrMeta+f');
		await expect(find).toBeVisible();
		await find.press('Escape');
	});

	test('Code fills the shared editor across themes without recreating it', async function () {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
		await new QuickAccess(page).runCommand('workbench.agentSessions.action.viewChanges');
		const editor = page.locator('[data-part="editor"]');
		const retained = await editor.locator('[data-editor-tool="files"] > .ash-editor-group').elementHandle();
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			for (const part of [page.locator('[data-part="sessions"]'), editor]) {
				await expect(part).toBeVisible();
				await expect(part).toHaveCSS('border-radius', '0px');
				await expect(part).toHaveCSS('outline-style', 'none');
				await expect(part).toHaveCSS('box-shadow', 'none');
				expect(await part.boundingBox()).toMatchObject({ y: 0, height: 900 });
				await expect(part).toHaveCSS('overflow', 'clip');
			}
			const workspace = editor.locator('[data-editor-tool="files"]');
			const part = workspace.locator(':scope > .ash-editor-group');
			await expect(workspace).toBeVisible();
			await expect.poll(() => part.evaluate(element => {
				const bounds = element.getBoundingClientRect();
				const outer = element.parentElement!.getBoundingClientRect();
				return [bounds.x - outer.x, bounds.y - outer.y, outer.right - bounds.right, outer.bottom - bounds.bottom].map(Math.round);
			})).toEqual([0, 0, 0, 0]);
			await expect(part).toHaveCSS('border-radius', '0px');
			await expect(part).toHaveCSS('box-shadow', 'none');
			await expect(editor.locator('[data-editor-tool="files"] .ash-editor-group:visible')).toHaveCSS('border-radius', '0px');
			const header = editor.locator('[data-editor-tool="files"] .ash-editor-group-header:visible');
			const firstTab = page.locator('[data-part="titlebar"] .ash-tab').first();
			const scope = header.getByRole('button', { name: /^All Changes/ });
			await expect(firstTab).toBeVisible();
			await expect(scope).toBeVisible();
			expect((await scope.boundingBox())!.x).toBeCloseTo((await firstTab.boundingBox())!.x, 0);
			const line = await header.evaluate(element => {
				const paint = getComputedStyle(element, '::after');
				return {
					content: paint.content,
					color: paint.borderBottomColor,
					style: paint.borderBottomStyle,
					thickness: paint.borderBottomWidth,
					bottom: paint.bottom,
					width: parseFloat(paint.width),
				};
			});
			expect(line).toMatchObject({ content: '""', style: 'solid', thickness: '1px', bottom: '0px' });
			expect(line.color).not.toBe('rgba(0, 0, 0, 0)');
			expect(line.width).toBeCloseTo((await header.boundingBox())!.width);
			await expect.poll(() => retained!.evaluate(element => element.isConnected)).toBe(true);
		}
	});

	test('Sessions background color updates the light content surfaces', async function () {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&treeSearch');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		const conversation = page.locator('[data-part="sessions"]');
		const titlebar = page.locator('.ash-sessions-titlebar');
		await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
		await expect(page.locator('.ash-sessions-files-view')).toBeVisible();
		const setBackground = (value: 'warm' | 'cool') => page.evaluate(value => window.ashSessionsIntegration.updateConfiguration('sessions.backgroundColor', value), value);
		const files = page.locator('.ash-desktop-auxiliarybar .ash-sessions-files-view');
		await setBackground('cool');
		const sidebar = page.locator('[data-part="sidebar"]');
		await expect(sidebar).toHaveCSS('background-color', 'rgb(250, 250, 250)');
		await expect(files).toHaveCSS('background-color', 'rgb(255, 255, 255)');
		await setBackground('warm');
		await expect(sidebar).toHaveCSS('background-color', 'rgb(245, 243, 240)');
		await expect(files).toHaveCSS('background-color', 'rgb(253, 252, 251)');
		await new QuickAccess(page).runCommand('workbench.agentSessions.action.viewChanges');
		await titlebar.locator('[data-action-id="ash.sessions.toggleInfo"] button').click();
		const changes = page.locator('[data-part="editor"]:has([data-editor-tool="files"])');
		const details = page.locator('.ash-desktop-auxiliarybar');
		await expect(details).toBeHidden();
		const info = conversation.locator('.ash-session-info:visible');
		const auxiliary = page.locator('.ash-sessions-auxiliarybar-frame');
		const checkedTools = titlebar.locator('[data-action-id] button.checked');
		await expect(changes).toBeVisible();
		await expect(info).toBeVisible();
		const shellBackground = () => page.locator('#app').evaluate(element => getComputedStyle(element).getPropertyValue('--ash-titleBar-background').trim());
		const setTheme = (theme: string) => page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
		const expectBackground = async (color: string) => {
			const rgb = Color.Format.CSS.formatRGB(Color.fromHex(color));
			await expect(conversation).toHaveCSS('background-color', rgb);
			await expect(changes).toHaveCSS('background-color', rgb);
			await expect(changes).toHaveCSS('--ash-multiDiffEditor-background', color);
			await expect(info).toHaveCSS('background-color', rgb);
			await expect(auxiliary).toHaveCSS('background-color', rgb);
			await expect(titlebar).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		};
		const expectCheckedTools = async (background: string) => {
			for (const id of ['toggleInfo']) {
				await expect(checkedTools.and(titlebar.locator(`[data-action-id="ash.sessions.${id}"] button`))).toHaveCSS('background-color', background);
			}
		};
		await setTheme('ash-light');
		await expect.poll(shellBackground).toBe('#ffffff');
		await expectBackground('#fdfcfb');
		await expectCheckedTools('rgb(212, 212, 212)');
		await setBackground('cool');
		await expectBackground('#ffffff');
		await expectCheckedTools('rgb(212, 212, 212)');
		for (const theme of ['ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await setTheme(theme);
			if (theme === 'ash-dark') {
				await expect.poll(shellBackground).toBe('#0f0f0e');
				await expectCheckedTools('rgb(44, 44, 42)');
			}
			const readColors = () => page.evaluate(() => ({
				conversation: getComputedStyle(document.querySelector('[data-part="sessions"]')!).backgroundColor,
				changes: getComputedStyle(document.querySelector('[data-part="editor"]:has([data-editor-tool="files"])')!).backgroundColor,
				info: getComputedStyle(document.querySelector('.ash-session-info')!).backgroundColor,
				titlebar: getComputedStyle(document.querySelector('.ash-sessions-titlebar')!).backgroundColor,
			}));
			const coolColors = await readColors();
			await setBackground('warm');
			await expect.poll(readColors).toEqual(coolColors);
			await setBackground('cool');
		}
		await setTheme('ash-light');
		await expectBackground('#ffffff');
		await setBackground('warm');
		await expectBackground('#fdfcfb');
	});


	for (const locale of ['en', 'zh-CN']) test(`Workspace mode selection slides behind stationary icons (${locale})`, async function () {
		const { page, info: testInfo } = browserTests;
		if (locale === 'zh-CN') await page.goto('/sessions.html?catalog&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		const control = page.locator('.ash-window-mode-control');
		if (locale === 'en') {
			await page.locator('[data-part="titlebar"]').screenshot({ path: testInfo.outputPath('titlebar-window-mode-light.png') });
		}
		const buttons = control.getByRole('button');
		const chat = buttons.nth(0);
		const code = buttons.nth(1);
		const iconBounds = () => control.locator('.ash-icon').evaluateAll(icons => icons.map(icon => icon.getBoundingClientRect().toJSON()));
		const initialBounds = await iconBounds();
		const initialSize = await control.boundingBox();
		const slider = () => control.evaluate(element => {
			const style = getComputedStyle(element, '::before');
			return { translate: style.translate, duration: style.transitionDuration, border: style.borderTopColor, width: Number.parseFloat(style.width) };
		});
		expect((await slider()).translate).toBe('0%');
		const motion = await control.evaluate(element => new Promise<{ translate: number; width: number; }>((resolve, reject) => {
			const timeout = setTimeout(() => { element.removeEventListener('transitionrun', onRun); reject(new Error('Selection slider did not start moving')); }, 5000);
			function onRun(event: Event): void {
				const transition = event as TransitionEvent;
				if (transition.propertyName !== 'translate' || transition.pseudoElement !== '::before') return;
				element.removeEventListener('transitionrun', onRun);
				clearTimeout(timeout);
				const animation = element.getAnimations({ subtree: true }).find(animation => animation instanceof CSSTransition && animation.transitionProperty === 'translate')!;
				animation.pause();
				animation.currentTime = Number(animation.effect!.getTiming().duration) / 2;
				const style = getComputedStyle(element, '::before');
				const result = { translate: Number.parseFloat(style.translate), width: Number.parseFloat(style.width) };
				animation.finish();
				resolve(result);
			}
			element.addEventListener('transitionrun', onRun);
			element.querySelectorAll<HTMLButtonElement>('button')[1]!.click();
		}));
		expect(motion.translate).toBeGreaterThan(0);
		expect(motion.translate).toBeLessThan(100);
		expect(motion.width).toBeCloseTo((await code.boundingBox())!.width, 1);
		expect(Math.round(initialSize!.height)).toBe(28);
		await expect(code).toHaveAttribute('aria-pressed', 'true');
		expect((await slider()).translate).toBe('100%');
		expect(await iconBounds()).toEqual(initialBounds);
		await code.press('ArrowLeft');
		await expect(chat).toBeFocused();
		await expect(code).toHaveAttribute('aria-pressed', 'true');
		await chat.press('Enter');
		await expect(chat).toHaveAttribute('aria-pressed', 'true');
		await page.emulateMedia({ reducedMotion: 'reduce' });
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await code.click();
			await expect(code).toHaveAttribute('aria-pressed', 'true');
			await expect.poll(async () => (await slider()).translate).toBe('100%');
			expect(Number.parseFloat((await slider()).duration)).toBeLessThan(0.001);
			await code.press('ArrowLeft');
			await expect(chat).toHaveCSS('outline-style', 'solid');
			if (theme.includes('high-contrast')) {
				expect((await slider()).border).toBe(await chat.evaluate(element => getComputedStyle(element).outlineColor));
			}
			await chat.press('Enter');
			await expect(chat).toHaveAttribute('aria-pressed', 'true');
			await expect.poll(async () => (await slider()).translate).toBe('0%');
			expect(Number.parseFloat((await slider()).duration)).toBeLessThan(0.001);
			expect(await iconBounds()).toEqual(initialBounds);
			expect(await control.boundingBox()).toEqual(initialSize);
		}
		await control.evaluate(element => element.setAttribute('dir', 'rtl'));
		await code.click();
		await expect(code).toHaveAttribute('aria-pressed', 'true');
		await expect.poll(async () => (await slider()).translate).toBe('-100%');
	});

	for (const locale of ['en', 'zh-CN']) test(`Edge-to-edge content tracks the sidebar through resizing and hiding (${locale})`, async function () {
		const { page } = browserTests;
		await page.goto(`/sessions.html?locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.projects"]').click();
		await expect(page.locator('.ash-projects')).toBeVisible();
		const sidebar = page.locator('[data-part="sidebar"]');
		const titlebar = page.locator('[data-part="titlebar"]');
		const editor = page.locator('[data-part="editor"]');
		const editorPane = page.locator('.ash-split-view-pane:has(> .ash-sessions-content-frame > [data-part="editor"])');
		const initialWidth = (await sidebar.boundingBox())!.width;
		const expectContentBoundary = async (): Promise<void> => {
			const boundary = await page.evaluate(() => {
				const titlebar = document.querySelector<HTMLElement>('[data-part="titlebar"]')!;
				const sidebar = document.querySelector<HTMLElement>('[data-part="sidebar"]')!;
				const content = sidebar.querySelector<HTMLElement>(':scope > .ash-workbench-part-content')!;
				const pane = content.querySelector<HTMLElement>('.ash-view-pane-container:not([hidden])')!;
				const mode = titlebar.querySelector<HTMLElement>('.ash-window-mode-control')!;
				const editor = document.querySelector<HTMLElement>('[data-part="editor"]')!;
				const column = editor.closest('.ash-split-view-pane')!;
				const divider = getComputedStyle(column, '::before');
				const sash = document.querySelector<HTMLElement>('.ash-primary-sidebar-sash')!;
				const feedback = getComputedStyle(sash, '::after');
				const transform = new DOMMatrix(feedback.transform);
				return {
					extraPaneHeight: content.clientHeight - pane.clientHeight,
					inheritedWidths: ['--ash-sessions-sidebar-width', '--ash-titlebar-trailing-region-width']
						.filter(name => [editor, mode].some(node => getComputedStyle(node).getPropertyValue(name))),
					dividerWidth: divider.width,
					dividerHeight: parseFloat(divider.height),
					columnHeight: column.getBoundingClientRect().height,
					dividerOffset: column.getBoundingClientRect().left + parseFloat(divider.left) - sidebar.getBoundingClientRect().right,
					frameGap: editor.getBoundingClientRect().left - sidebar.getBoundingClientRect().right,
					topGap: editor.getBoundingClientRect().top - titlebar.getBoundingClientRect().top,
					feedbackOffset: sash.getBoundingClientRect().left + parseFloat(feedback.left) + transform.m41 + parseFloat(feedback.width) / 2 - sidebar.getBoundingClientRect().right - parseFloat(divider.width) / 2,
					leadingSeparators: [...document.querySelectorAll('[data-part="editor"] .ash-split-view-separator-border')].map(split => {
						const first = [...split.children].find(child => child.classList.contains('ash-split-view-pane') && !(child as HTMLElement).hidden);
						return first ? getComputedStyle(first, '::before').content : 'none';
					}),
				};
			});
			expect(boundary.extraPaneHeight, 'Sidebar layout and ResizeObserver must agree on the available pane height').toBe(0);
			expect(boundary.inheritedWidths, 'Editor content and mode buttons must not inherit live sash widths').toEqual([]);
			expect(boundary.dividerWidth).toBe('1px');
			expect(boundary.dividerHeight).toBe(boundary.columnHeight);
			expect(boundary.dividerOffset).toBeCloseTo(0, 3);
			expect(boundary.frameGap).toBe(0);
			expect(boundary.topGap).toBe(0);
			expect(boundary.feedbackOffset).toBeCloseTo(0, 3);
			expect(boundary.leadingSeparators.every(content => content === 'none')).toBe(true);
		};
		for (const [theme, color, divider] of [
			['ash-light', 'rgb(229, 229, 229)', [214, 213, 210, 255]],
			['ash-dark', 'rgba(255, 255, 255, 0.08)', [53, 53, 52, 255]],
			['ash-high-contrast-dark', 'rgb(255, 255, 255)'],
			['ash-high-contrast-light', 'rgb(0, 0, 0)'],
		] as const) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await expect(sidebar).toHaveCSS('border-right-width', '0px');
			await expect(sidebar.locator('.ash-sessions-sidebar-footer')).toHaveCSS('border-top-color', color);
			await expect(titlebar).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			if (divider) {
				const dividerPixel = () => editorPane.evaluate(column => {
					const context = new OffscreenCanvas(1, 1).getContext('2d')!;
					context.fillStyle = getComputedStyle(column, '::before').backgroundColor;
					context.fillRect(0, 0, 1, 1);
					return [...context.getImageData(0, 0, 1, 1).data];
				});
				await page.evaluate(() => document.documentElement.dataset.windowMaterial = 'mica');
				expect(await dividerPixel()).toEqual(divider);
				await page.evaluate(() => delete document.documentElement.dataset.windowMaterial);
				expect(await dividerPixel()).toEqual(divider);
			} else {
				await expect(editorPane).toHaveCSS('background-color', color, { pseudo: 'before' });
			}
			await expect(editor).toHaveCSS('outline-style', 'none');
			expect((await sidebar.boundingBox())!.width).toBe(initialWidth);
			await expectContentBoundary();
		}
		await page.evaluate(async () => {
			await window.ashSessionsIntegration.setTheme('ash-light');
			await window.ashSessionsIntegration.updateConfiguration('workbench.colorCustomizations', { 'sideBar.background': '#ebeff4', 'sideBar.border': '#123456' });
		});
		await expect(editorPane).toHaveCSS('background-color', 'rgb(18, 52, 86)', { pseudo: 'before' });
		await expect(sidebar.locator('.ash-sessions-sidebar-footer')).toHaveCSS('border-top-color', 'rgb(18, 52, 86)');
		await expect(page.locator('.ash-sessions-workbench-layout')).toHaveCSS('background-color', 'rgb(235, 239, 244)');
		await expect(titlebar).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expectContentBoundary();
		const sash = page.locator('.ash-primary-sidebar-sash');
		await expect(page.locator('.ash-sessions-window')).not.toHaveClass(/ash-sash-handle-scope/);
		await expect(page.locator('.ash-sessions-workbench-layout > .ash-grid.ash-sash-handle-scope .ash-primary-sidebar-sash')).toBeVisible();
		await sash.focus();
		await sash.press('ArrowRight');
		await expect.poll(async () => (await sidebar.boundingBox())!.width).toBeGreaterThan(initialWidth);
		await expectContentBoundary();
		const bounds = (await sash.boundingBox())!;
		const x = bounds.x + bounds.width / 2;
		const y = bounds.y + bounds.height / 2;
		const dragWidth = (await sidebar.boundingBox())!.width;
		await page.mouse.move(x, y);
		await page.mouse.down();
		try {
			for (const delta of [12, 48, 24, 72]) {
				await page.mouse.move(x + delta, y);
				await expect.poll(async () => (await sidebar.boundingBox())!.width).toBeCloseTo(dragWidth + delta, 1);
				await expectContentBoundary();
			}
		} finally {
			await page.mouse.up();
		}
		const toggle = page.locator('[data-action-id="ash.sessions.toggleSidebar"] button');
		await toggle.click();
		await expect(sidebar).toBeHidden();
		await expect.poll(async () => (await page.locator('[data-part="editor"]').boundingBox())!.x).toBe(0);
		await expect(editorPane).toHaveCSS('content', 'none', { pseudo: 'before' });
		await toggle.click();
		await expect(sidebar).toBeVisible();
		await expectContentBoundary();
	});

	for (const locale of ['en', 'zh-CN']) test(`Sessions collapsed sidebar hides all navigation and gives its width to the conversation (${locale})`, async function () {
		const { page } = browserTests;
		await page.goto(`/sessions.html?locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const chinese = locale === 'zh-CN';
		const toggle = page.locator('[data-action-id="ash.sessions.toggleSidebar"] button');
		const sidebar = page.locator('[data-part="sidebar"]');
		const sessions = page.locator('[data-part="sessions"]');
		const navigation = page.locator('.ash-sessions-activity-content');
		const accounts = page.locator('.ash-sessions-activity-bottom');
		const modes = page.locator('.ash-window-mode-control');
		const newChat = navigation.getByRole('button', { name: chinese ? '新建聊天' : 'New Chat', exact: true });
		await expect(newChat).toBeVisible();
		await expect(modes).toBeVisible();
		const sidebarBounds = (await sidebar.boundingBox())!;
		const expanded = (await sessions.boundingBox())!;
		await toggle.focus();
		await page.keyboard.press('Enter');
		await expect(sidebar).toBeHidden();
		await expect(page.locator('[data-part="activitybar"]')).toHaveCount(0);
		await expect(navigation).toBeHidden();
		await expect(accounts).toBeHidden();
		await expect(modes).toBeHidden();
		await expect(page.getByRole('toolbar', { name: chinese ? '聊天与代码' : 'Chat and Code', exact: true })).toHaveCount(0);
		await expect(page.locator('[data-action-id="sessions.newSession"] button')).toBeHidden();
		await expect(newChat).toHaveCount(0);
		await expect(page.getByRole('button', { name: chinese ? '账户' : 'Accounts', exact: true })).toHaveCount(0);
		await expect.poll(async () => {
			const collapsed = (await sessions.boundingBox())!;
			return Math.abs(collapsed.x + collapsed.width - expanded.x - expanded.width);
		}).toBeLessThanOrEqual(1);
		await expect.poll(async () => Math.round((await sessions.boundingBox())!.x - sidebarBounds.x)).toBe(0);
		await expect(toggle).toHaveAttribute('aria-label', chinese ? '显示侧边栏' : 'Show sidebar');
		await expect(toggle).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(sidebar).toBeVisible();
		await expect(navigation).toBeVisible();
		await expect(modes).toBeVisible();
		await expect(newChat).toBeVisible();
		await expect(page.getByRole('button', { name: chinese ? '账户' : 'Accounts', exact: true })).toBeVisible();
		if (!chinese) { await expectActivityIconSize(navigation, 20, 6); }
		await expect.poll(async () => Math.round((await sessions.boundingBox())!.width)).toBe(Math.round(expanded.width));
	});

	for (const locale of ['en', 'zh-CN']) test(`Projects list keeps toolbar controls compact without changing shared button defaults (${locale})`, async function () {
		const { page, info: testInfo } = browserTests;
		const chinese = locale === 'zh-CN';
		await page.goto(`/sessions.html?search${chinese ? '&locale=zh-CN' : ''}`);
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const toolbar = page.getByRole('toolbar', { name: chinese ? '项目操作' : 'Project actions', exact: true });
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

	for (const locale of ['en', 'zh-CN']) test(`Sessions icon roles stay independent of IDE defaults (${locale})`, async function () {
		const { page, context, info: testInfo } = browserTests;
		await page.goto(`/sessions.html?catalog&search&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await expect(page.locator('.ash-sessions-chat-slot.active :is(.ash-chat-input-send-action, .ash-chat-input-voice-action) .ash-icon')).toHaveCount(1);
		const primary = page.locator('[data-part="titlebar"] .ash-icon-label-icon > .ash-icon, .ash-window-mode-control .ash-segmented-control-option > .ash-icon, :is(.ash-chat-input-send-action, .ash-chat-input-voice-action) .ash-icon');
		const inline = page.locator('.ash-sessions-list:visible [data-section="recent"] [data-ash-icon-id="list-filter"]');
		const accounts = page.locator('[data-action-id="sessions.activity.accounts"] button');
		await page.locator('.ash-sessions-window').evaluate(element => {
			const icon = element.querySelector('.ash-icon')!.cloneNode(true) as HTMLElement;
			icon.dataset.iconSizeProbe = 'default';
			icon.style.position = 'absolute';
			icon.style.left = '-10000px';
			element.append(icon);
		});
		const defaultIcon = page.locator('[data-icon-size-probe="default"]');
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await expect(defaultIcon).toHaveCSS('font-size', '20px');
			expect(await defaultIcon.evaluate(icon => getComputedStyle(icon).getPropertyValue('--ash-lxiconFontSize').trim())).toBe('16px');
			expect(await primary.count()).toBeGreaterThan(5);
			for (const icon of await primary.all()) {
				await expect(icon).toHaveCSS('font-size', '20px');
				await expect(icon).toHaveCSS('width', '20px');
				await expect(icon).toHaveCSS('height', '20px');
			}
			await expect(inline).toHaveCSS('width', '20px');
			await expect(inline).toHaveCSS('font-size', '20px');
			await expect(page.getByRole('note').locator('.ash-icon')).toHaveCSS('font-size', '20px');
			await accounts.press('Enter');
			const menu = page.getByRole('menu');
			for (const [icons, size] of [
				[menu.locator('.ash-icon:not(.ash-submenu-indicator > .ash-icon)'), '20px'],
				[menu.locator('.ash-submenu-indicator > .ash-icon'), '16px'],
			] as const) {
				await expect(icons.first()).toBeVisible();
				for (const icon of await icons.all()) {
					await expect(icon).toHaveCSS('font-size', size);
					await expect(icon).toHaveCSS('width', size);
				}
			}
			await page.keyboard.press('Escape');
			await expect(accounts).toBeFocused();
		}
		await defaultIcon.evaluate(element => element.remove());
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		await page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor').getByRole('textbox').focus();
		await page.keyboard.insertText('Icon sizing draft');
		await expect(page.locator('.ash-sessions-chat-slot.active .ash-chat-input-send-action .ash-icon')).toHaveCSS('font-size', '20px');
		await page.screenshot({ path: testInfo.outputPath(`sessions-icon-roles-${locale}.png`) });
		const ide = await context.newPage();
		try {
			await ide.goto('/chatInput.html?inlineCode=1');
			const ideIcon = ide.locator(':is(.ash-chat-input-send-action, .ash-chat-input-voice-action) .ash-icon').first();
			await expect(ideIcon).toHaveCSS('font-size', '16px');
			await expect(ideIcon).toHaveCSS('width', '16px');
		} finally { await ide.close(); }
	});

	for (const locale of ['en', 'zh-CN']) test(`Code creates a project from local source folders (${locale})`, async function () {
		const { page, info: testInfo } = browserTests;
		const chinese = locale === 'zh-CN';
		await page.goto(`/sessions.html?projectCreation&codeProjectCreation&codeProjectPrimary&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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
		await page.goto('/sessions.html?projectCreation&codeProjectEdit&pinnedProject=code-project&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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
		await page.goto('/sessions.html?projectCreation&codeProjectPrimary&pinnedProject=code-project&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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
			await page.goto(`/sessions.html?catalog&search&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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
				await page.goto(`/sessions.html?catalog&search&locale=${locale}`);
				await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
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
				const create = page.locator('[data-part="editor"] .ash-projects-view .ash-catalog-header').getByRole('toolbar', { name: chinese ? '项目操作' : 'Project actions', exact: true }).getByRole('button', { name: chinese ? '新建项目' : 'New project', exact: true });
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

	test('Ash Light separates primary actions from descriptions in Chat and Code', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&catalog&search&projectPicker&environmentSetup&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		const sidebar = page.locator('[data-part="sidebar"]');
		const title = sidebar.locator('.ash-pane-composite-title');
		const primary = 'rgb(26, 26, 26)';
		const tipText = page.locator('.ash-chat-input-tip:visible .ash-markdown p');
		await expect(sidebar).toHaveCSS('background-color', 'rgb(245, 243, 240)');
		await expect(title).toBeHidden();
		await expect(page.locator('.ash-sessions-native-chat-welcome-heading')).toHaveCSS('color', primary);
		const section = sidebar.locator('.ash-sessions-list-section .ash-sessions-list-section-label:visible').first();
		await expect(section).toHaveCSS('color', primary);
		await expect(section).toHaveCSS('font-weight', '500');
		await expect(tipText).toBeVisible();
		const onGray = await tipText.evaluate(element => getComputedStyle(element).color);
		expect(onGray).not.toBe(primary);

		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('[data-action-id="sessions.newSession"] button').click();
		const chat = page.locator('.ash-sessions-chat-slot.active .ash-chat');
		const choose = chat.getByRole('button', { name: 'Choose environment', exact: true });
		await expect(title).toBeHidden();
		await expect(section).toHaveCSS('color', primary);
		await expect(sidebar.getByRole('button', { name: 'Task from Host A', exact: true })).toHaveCSS('color', primary);
		await expect(choose).toHaveCSS('color', primary);
		await expect(chat.locator('.ash-chat-permission-indicator')).toHaveCSS('color', primary);
		await expect(chat.locator('.ash-sessions-environment-picker')).toHaveCSS('color', primary);
		await expect(chat.locator('.ash-sessions-workspace-picker')).toHaveCSS('color', primary);
		await expect(tipText).toHaveCSS('color', onGray);

		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.colorCustomizations', {
			foreground: '#123456', 'description.foreground': '#345678',
		}));
		await expect(choose).toHaveCSS('color', 'rgb(18, 52, 86)');
		await expect(sidebar.getByRole('button', { name: 'Task from Host A', exact: true })).toHaveCSS('color', 'rgb(18, 52, 86)');
		await expect(chat.locator('.ash-sessions-environment-picker')).toHaveCSS('color', 'rgb(18, 52, 86)');
		await expect(chat.locator('.ash-sessions-workspace-picker')).toHaveCSS('color', 'rgb(18, 52, 86)');
	});

	test('Code tips stay above the composer without shifting the new conversation', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&catalog&search&projectPicker&environmentSetup&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('[data-action-id="sessions.newSession"] button').click();
		const chat = page.locator('.ash-sessions-chat-slot.active .ash-chat');
		const card = chat.locator('.ash-sessions-environment-card');
		const form = chat.locator('form.ash-chat-input-container');
		const tip = chat.locator('.ash-chat-input-tip');
		await expect(card).toBeVisible();
		await expect(tip).toBeVisible();

		const cardBounds = (await card.boundingBox())!;
		const formBounds = (await form.boundingBox())!;
		const tipBounds = (await tip.boundingBox())!;
		expect(tipBounds.y + tipBounds.height).toBeLessThan(formBounds.y);
		expect(tipBounds.x).toBeCloseTo(formBounds.x);
		expect(tipBounds.width).toBeCloseTo(formBounds.width);

		const dismissTip = tip.getByRole('button', { name: 'Dismiss tip', exact: true });
		const viewport = page.viewportSize()!;
		await dismissTip.focus();
		await page.setViewportSize({ width: 420, height: 270 });
		await expect(tip).toBeHidden();
		await expect(form.getByRole('textbox')).toBeFocused();
		await card.getByRole('button', { name: 'Choose environment', exact: true }).click({ trial: true });
		await page.setViewportSize(viewport);
		await expect(tip).toBeVisible();

		await expect(tip).toContainText('Attach text files');
		await dismissTip.press('Enter');
		await expect(tip).toBeHidden();
		await expect(form.getByRole('textbox')).toBeFocused();
		expect(await card.boundingBox()).toEqual(cardBounds);
		expect(await form.boundingBox()).toEqual(formBounds);

		await page.locator('[data-action-id="sessions.newSession"] button').click();
		await expect(tip).toContainText('Start the message with /plan');
		expect((await tip.boundingBox())!.y + (await tip.boundingBox())!.height).toBeLessThan(formBounds.y);
		expect(await card.boundingBox()).toEqual(cardBounds);
		expect(await form.boundingBox()).toEqual(formBounds);
	});

	for (const locale of ['en', 'zh-CN']) test(`Code opens and creates an environment from the new conversation (${locale})`, async () => {
		const { page, info: testInfo } = browserTests;
		const chinese = locale === 'zh-CN';
		await page.goto(`/sessions.html?multiHost&catalog&search&projectPicker&environmentSetup&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		if (chinese) await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('[data-action-id="sessions.newSession"] button').click();
		const chat = page.locator('.ash-sessions-chat-slot.active .ash-chat');
		const card = chat.locator('.ash-sessions-environment-card');
		const trigger = card.getByRole('button', { name: chinese ? '选择环境' : 'Choose environment', exact: true });
		const project = chat.locator('.ash-sessions-workspace-picker');
		const host = chat.locator('.ash-sessions-environment-picker');
		const dialog = page.getByRole('dialog', { name: chinese ? '新建环境' : 'New Environment', exact: true });
		const name = dialog.getByRole('textbox', { name: chinese ? '名称' : 'Name', exact: true });
		await expect(trigger).toBeVisible();
		const indicator = trigger.locator('[data-ash-icon-id="chevron-down-compact"]');
		await expect(indicator).toHaveCSS('font-size', '12px');
		await host.press('Enter');
		const environmentMenu = page.locator('.ash-sessions-environment-menu');
		const localEnvironment = environmentMenu.getByRole('menuitemradio', { name: chinese ? '此电脑' : 'This Computer', checked: true, exact: true });
		const localLabel = localEnvironment.locator('.ash-button-label');
		const localCheck = localEnvironment.locator('.ash-menu-trailing-slot [data-ash-icon-id="check-large"]');
		await expect(localEnvironment.locator('.ash-menu-leading-slot [data-ash-icon-id="local"]')).toBeVisible();
		await expect(localCheck).toBeVisible();
		const labelBounds = (await localLabel.boundingBox())!;
		const checkBounds = (await localCheck.boundingBox())!;
		expect(checkBounds.x).toBeGreaterThanOrEqual(labelBounds.x + labelBounds.width);
		await page.keyboard.press('Escape');
		await expect(environmentMenu).toBeHidden();
		await expect(host).toBeFocused();
		const recentProjects = card.getByRole('group', { name: chinese ? '最近打开的项目' : 'Recent projects', exact: true });
		const recentProject = recentProjects.getByRole('button', { name: 'host-a', exact: true });
		await expect(project).toHaveText(chinese ? '选择项目' : 'Choose project');
		await recentProject.press('Enter');
		await expect(project).toHaveText('Search project fixture');
		await expect(recentProject).toHaveAttribute('aria-pressed', 'true');
		const changes = card.getByRole('button', { name: chinese ? '未提交的更改（1）' : 'Uncommitted Changes (1)', exact: true });
		const changesIcon = changes.locator('[data-ash-icon-id="diff-changes"]');
		await expect(changesIcon).toBeVisible();
		await expect(changesIcon).toHaveCSS('font-size', '20px');
		await expect(changesIcon).toHaveCSS('width', '20px');
		await expect(card).toHaveCSS('border-style', 'solid');
		const bounds = (await card.boundingBox())!;
		const chatBounds = (await chat.boundingBox())!;
		const composerBounds = (await chat.locator('.ash-chat-input-part').boundingBox())!;
		expect(bounds.x + bounds.width / 2).toBeCloseTo(chatBounds.x + chatBounds.width / 2, 0);
		expect(bounds.y + bounds.height).toBeLessThan(composerBounds.y);
		await page.screenshot({ path: testInfo.outputPath(`new-chat-environment-${locale}.png`) });
		await trigger.press('Enter');
		await expect(dialog).not.toHaveAttribute('aria-modal', 'true');
		await expect(name).toBeFocused();
		await expect(name).toHaveValue('host-a');
		await expect(name).toHaveCSS('height', '28px');
		await name.press('Enter');
		await expect(name).toBeFocused();
		const runInLabel = chinese ? '运行位置' : 'Run in';
		const runIn = dialog.getByRole('button', { name: runInLabel, exact: true });
		const hosts = dialog.getByRole('menu', { name: runInLabel, exact: true });
		const thisComputer = hosts.getByRole('menuitemradio', { name: chinese ? '此电脑' : 'This Computer', exact: true });
		await expect(runIn).toHaveCSS('height', '28px');
		const worktreePath = URI.file('/workspace/host-a').fsPath;
		const worktreeLabel = chinese ? `${worktreePath} 的工作树` : `Worktree for ${worktreePath}`;
		const worktree = dialog.getByRole('button', { name: worktreeLabel, exact: true });
		await expect(worktree).toBeVisible();
		const variablesTitle = chinese ? '环境变量' : 'Environment variables';
		const variables = dialog.getByRole('button', { name: variablesTitle, exact: true });
		await expect(variables).toBeVisible();
		await page.screenshot({ path: testInfo.outputPath(`new-environment-dialog-${locale}.png`) });
		await variables.click();
		const editor = page.getByRole('dialog', { name: variablesTitle, exact: true });
		const text = editor.getByRole('textbox', { name: variablesTitle, exact: true });
		const done = editor.getByRole('button', { name: chinese ? '完成' : 'Done', exact: true });
		await expect(text).toBeFocused();
		await text.fill('missing assignment');
		await done.click();
		await expect(editor.getByRole('alert')).toContainText(chinese ? '第 1 行' : 'line 1');
		await editor.getByRole('button', { name: chinese ? '返回' : 'Back', exact: true }).click();
		await expect(variables).toBeFocused();
		await variables.click();
		await expect(text).toHaveValue('');
		await done.press('Enter');
		await expect(variables).toBeFocused();
		const addFolder = dialog.locator('.ash-environment-folder-section > .ash-environment-row > button').first();
		await addFolder.click();
		const folderSearch = dialog.locator('.ash-environment-recent .ash-input-box-filter input');
		await expect(folderSearch).toBeFocused();
		await dialog.screenshot({ path: testInfo.outputPath(`folders-search-${locale}.png`) });
		const recentDocs = dialog.locator('.ash-environment-recent').getByRole('button', { name: 'docs', exact: true });
		await expect(recentDocs).toBeVisible();
		await folderSearch.fill('missing');
		await folderSearch.press('Enter');
		await expect(folderSearch).toBeFocused();
		await expect(recentDocs).toHaveCount(0);
		await folderSearch.press('Escape');
		await expect(addFolder).toBeFocused();
		await runIn.press('ArrowDown');
		await expect(hosts).toBeVisible();
		await expect(thisComputer).toHaveAttribute('aria-checked', 'true');
		await expect(hosts.getByRole('menuitem', { name: chinese ? '云端（不可用）' : 'Cloud (unavailable)', exact: true })).toBeDisabled();
		const hostPopup = dialog.locator('.ash-action-widget').filter({ has: page.getByRole('menu', { name: runInLabel, exact: true }) });
		await expectMenuSurface(hostPopup);
		await page.keyboard.press('Alt+F1');
		const actionHelp = page.locator('.ash-accessible-view-content');
		await expect(actionHelp).toHaveValue(chinese ? /用上下方向键切换可用操作/u : /move between available actions/u);
		await page.keyboard.press('Escape');
		await expect(actionHelp).toHaveCount(0);
		await expect(thisComputer).toBeFocused();
		const expectHostMenuAligned = () => expect.poll(async () => {
			const triggerBounds = (await runIn.boundingBox())!;
			const popupBounds = (await hostPopup.boundingBox())!;
			return Math.max(Math.abs(popupBounds.x - triggerBounds.x), Math.abs(popupBounds.x + popupBounds.width - triggerBounds.x - triggerBounds.width));
		}).toBeLessThan(0.5);
		await expectHostMenuAligned();
		await page.screenshot({ path: testInfo.outputPath(`new-environment-host-menu-${locale}.png`) });
		const viewport = page.viewportSize()!;
		const initialTriggerWidth = (await runIn.boundingBox())!.width;
		await page.setViewportSize({ width: 450, height: viewport.height });
		await expect.poll(async () => (await runIn.boundingBox())!.width).toBeLessThan(initialTriggerWidth);
		await expectHostMenuAligned();
		await page.setViewportSize(viewport);
		await expectHostMenuAligned();
		await page.keyboard.press('Escape');
		await expect(hosts).toHaveCount(0);
		await expect(runIn).toBeFocused();
		await worktree.press('Enter');
		const worktrees = dialog.getByRole('menu', { name: worktreeLabel, exact: true });
		await expect(worktrees.getByRole('menuitemradio', { name: chinese ? '原始文件夹' : 'Original folder', exact: true })).toHaveAttribute('aria-checked', 'true');
		await page.keyboard.press('Escape');
		await expect(worktrees).toHaveCount(0);
		await expect(worktree).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
		await expect(trigger).toBeFocused();
		await trigger.press('Space');
		await name.fill('Fixture environment');
		await dialog.getByRole('button', { name: chinese ? '关闭对话框' : 'Close Dialog', exact: true }).click();
		const confirmation = page.getByRole('dialog', { name: chinese ? '放弃未保存的更改？' : 'Discard unsaved changes?', exact: true });
		await confirmation.getByRole('button', { name: chinese ? '继续编辑' : 'Keep editing', exact: true }).click();
		await expect(name).toHaveValue('Fixture environment');
		await dialog.getByRole('button', { name: chinese ? '创建环境' : 'Create environment', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await expect(host).toHaveText('Fixture environment');
		await expect(project).toHaveText('Search project fixture');
		await expect(trigger).toBeFocused();
		await page.locator('.ash-sessions-list').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await expect(trigger).toHaveCount(0);
		await page.locator('[data-action-id="sessions.newSession"] button').click();
		await trigger.press('Enter');
		await runIn.click();
		await hosts.getByRole('menuitemradio', { name: 'Host A', exact: true }).click();
		await expect(runIn).toHaveText('Host A');
		await expect(runIn).toBeFocused();
		await runIn.click();
		await thisComputer.click();
		await expect(runIn).toHaveText(chinese ? '此电脑' : 'This Computer');
		await dialog.getByRole('button', { name: chinese ? '+ 添加' : '+ Add', exact: true }).click();
		await dialog.getByRole('button', { name: 'host-a', exact: true }).click();
		await name.fill('Local folder environment');
		await dialog.getByRole('button', { name: chinese ? '创建环境' : 'Create environment', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await expect(host).toHaveText('Local folder environment');
		await expect(project).toHaveText('Search project fixture');
	});

	test('Code image attachment removal uses the regular icon size and a 28px button', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&environmentSetup&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const form = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-container');
		const editor = new Editor(form);
		await editor.waitForEditorFocus();
		await editor.input.evaluate(element => {
			const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='), char => char.charCodeAt(0));
			const clipboardData = new DataTransfer();
			clipboardData.items.add(new File([bytes], 'icon-size.png', { type: 'image/png' }));
			element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
		});
		const thumbnail = form.locator('.ash-chat-image-attachment-thumbnail.loaded');
		const remove = thumbnail.getByRole('button', { name: 'Remove icon-size.png', exact: true });
		const icon = remove.locator('.ash-icon');
		await expect(icon).toHaveCSS('font-size', '20px');
		await expect(icon).toHaveCSS('width', '20px');
		await expect(remove).toHaveCSS('width', '28px');
		await remove.press('Enter');
		await expect(thumbnail).toHaveCount(0);
		await expect(editor.input).toBeFocused();
	});

	for (const locale of ['en', 'zh-CN']) test(`Sessions Appearance applies the motion preference immediately (${locale})`, async () => {
		const { page } = browserTests;
		const chinese = locale === 'zh-CN';
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.goto(`/sessions.html?catalog&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.getByRole('button', { name: chinese ? '账户' : 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: chinese ? '设置' : 'Settings', exact: true }).click();
		const settings = page.locator('.ash-sessions-settings');
		const navigation = sessionsSettingsNavigation(settings);
		await navigation.getByRole('button', { name: chinese ? '外观' : 'Appearance', exact: true }).click();
		const motion = settings.getByRole('combobox', { name: chinese ? '减少动态效果' : 'Reduce motion', exact: true });
		const root = page.locator('.ash-sessions-window');
		await expect(motion).toHaveText(chinese ? '系统' : 'System');
		await motion.click();
		await page.getByRole('option', { name: chinese ? '开启' : 'On', exact: true }).click();
		await expect(root).toHaveClass(/ash-reduce-motion/);
		const duration = await motion.evaluate(element => parseFloat(getComputedStyle(element).transitionDuration));
		expect(duration).toBeCloseTo(0.00001, 7);
		await navigation.getByRole('button', { name: chinese ? '桌面应用' : 'Desktop app', exact: true }).click();
		await navigation.getByRole('searchbox').fill('@id:sessions.reduceMotion');
		await expect(motion).toHaveText(chinese ? '开启' : 'On');
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await motion.click();
		await page.getByRole('option', { name: chinese ? '关闭' : 'Off', exact: true }).click();
		await expect(root).toHaveClass(/ash-enable-motion/);
		await motion.click();
		await page.getByRole('option', { name: chinese ? '系统' : 'System', exact: true }).click();
		await expect(root).toHaveClass(/ash-reduce-motion/);
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await expect(root).toHaveClass(/ash-enable-motion/);
	});

	for (const locale of ['en', 'zh-CN']) test(`Sessions Appearance switches theme presets with an icon segmented control (${locale})`, async () => {
		const { page, info: testInfo } = browserTests;
		const chinese = locale === 'zh-CN';
		await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/sessions.html?catalog&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.getByRole('button', { name: chinese ? '账户' : 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: chinese ? '设置' : 'Settings', exact: true }).click();
		const settings = page.locator('.ash-sessions-settings');
		const navigation = sessionsSettingsNavigation(settings);
		await navigation.getByRole('button', { name: chinese ? '外观' : 'Appearance', exact: true }).click();
		const colorsGroup = settings.locator('[data-settings-tree-group-id="sessions.category.appearance.group.colors"]');
		const row = colorsGroup.locator('[data-settings-item-id]').first();
		await expect(row).toHaveAttribute('data-settings-item-id', 'workbench.colorTheme');
		await row.scrollIntoViewIfNeeded();
		const control = row.getByRole('toolbar', { name: chinese ? '主题' : 'Theme', exact: true });
		await expect(control).toHaveClass(/\bash-segmented-control-icon\b/);
		const buttons = control.getByRole('button');
		const labels = chinese ? ['系统', '浅色', '深色'] : ['System', 'Light', 'Dark'];
		const iconIds = ['desktop', 'sun', 'moon'];
		await expect(buttons).toHaveCount(3);
		for (let i = 0; i < 3; i++) {
			await expect(buttons.nth(i)).toHaveAccessibleName(labels[i]!);
			const icon = buttons.nth(i).locator('.ash-icon');
			await expect(icon).toHaveAttribute('data-ash-icon-id', iconIds[i]!);
			await expect(icon).toHaveCSS('font-size', '20px');
			await expect(icon).toHaveCSS('font-family', /Ash UI Variable/);
		}
		await expect(buttons.nth(0)).toHaveAttribute('aria-pressed', 'true');
		await expect(buttons.nth(1)).toHaveAttribute('aria-pressed', 'false');
		await expect(buttons.nth(2)).toHaveAttribute('aria-pressed', 'false');
		const controlBox = (await control.boundingBox())!;
		expect(Math.round(controlBox.height)).toBe(28);
		await settings.locator('.ash-sessions-settings-page').screenshot({ path: testInfo.outputPath(`appearance-theme-system-${locale}.png`) });
		await buttons.nth(2).click();
		await expect(buttons.nth(2)).toHaveAttribute('aria-pressed', 'true');
		await expect(page.locator('html')).toHaveAttribute('data-color-theme', 'ash-dark');
		await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'dark');
		if (!chinese) {
			await settings.locator('.ash-sessions-settings-page').screenshot({ path: testInfo.outputPath('appearance-theme-dark-en.png') });
		}
		await buttons.nth(2).focus();
		await buttons.nth(2).press('ArrowLeft');
		await expect(buttons.nth(1)).toBeFocused();
		await buttons.nth(1).press('Enter');
		await expect(buttons.nth(1)).toHaveAttribute('aria-pressed', 'true');
		await expect(buttons.nth(1)).toBeFocused();
		await expect(page.locator('html')).toHaveAttribute('data-color-theme', 'ash-light');
		await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'light');
		if (!chinese) {
			await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-light'));
			await expect(control).toHaveClass(/\bash-segmented-control-unselected\b/);
			await expect(buttons.nth(0)).toHaveAttribute('aria-pressed', 'false');
			await expect(buttons.nth(1)).toHaveAttribute('aria-pressed', 'false');
			await expect(buttons.nth(2)).toHaveAttribute('aria-pressed', 'false');
			await settings.locator('.ash-sessions-settings-page').screenshot({ path: testInfo.outputPath('appearance-theme-hc-light-en.png') });
			await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
			await settings.locator('.ash-sessions-settings-page').screenshot({ path: testInfo.outputPath('appearance-theme-hc-dark-en.png') });
		}
		await buttons.nth(0).click();
		await expect(buttons.nth(0)).toHaveAttribute('aria-pressed', 'true');
		await expect(page.locator('html')).toHaveAttribute('data-color-theme', 'ash-light');
		await page.emulateMedia({ colorScheme: 'dark' });
		await expect(page.locator('html')).toHaveAttribute('data-color-theme', 'ash-dark');
		await page.emulateMedia({ colorScheme: 'light' });
		await expect(page.locator('html')).toHaveAttribute('data-color-theme', 'ash-light');
		await buttons.nth(1).hover();
		await expect(page.getByRole('tooltip')).toHaveText(labels[1]!);
		await navigation.getByRole('button', { name: chinese ? '桌面应用' : 'Desktop app', exact: true }).click();
		await navigation.getByRole('searchbox').fill('@id:workbench.colorTheme');
		await expect(control).toBeVisible();
		await expect(buttons.nth(0)).toHaveAttribute('aria-pressed', 'true');
	});

	test('chat content width keeps the sticky prompt centered inside a full-width chat', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		const slot = page.locator('.ash-sessions-chat-slot.active');
		const prompt = slot.locator('.ash-chat-sticky-prompt');
		await expect(prompt).toHaveCount(1);
		const column = slot.locator('.ash-chat-content-layout');
		for (const width of [480, 600, 0]) {
			await page.evaluate(value => window.ashSessionsIntegration.updateConfiguration('chat.maxContentWidth', value), width);
			// Reproduce a split widget's full-width override without reducing the available space.
			await column.evaluate(node => node.style.setProperty('--ash-chat-content-max-width', '100%'));
			await expect(prompt).toHaveCSS('max-width', width ? width + 'px' : '100%');
			const bounds = await prompt.evaluate(node => {
				const rect = node.getBoundingClientRect();
				const parent = node.parentElement!.getBoundingClientRect();
				return { width: rect.width, offset: rect.left + rect.width / 2 - parent.left - parent.width / 2 };
			});
			if (width) expect(bounds.width).toBe(width);
			else expect(bounds.width).toBeGreaterThan(600);
			expect(Math.abs(bounds.offset)).toBeLessThan(1);
		}
	});

	for (const locale of ['en', 'zh-CN']) test(`Sessions Appearance previews chat content width and saves on blur (${locale})`, async () => {
		const { page, info: testInfo } = browserTests;
		const chinese = locale === 'zh-CN';
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/sessions.html?catalog&multiHost&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		if (chinese) await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		const settings = page.locator('.ash-sessions-settings');
		const navigation = sessionsSettingsNavigation(settings);
		const row = settings.locator('[data-settings-item-id="chat.maxContentWidth"]');
		const labels = chinese ? ['窄', '默认', '宽', '铺满'] : ['Narrow', 'Default', 'Wide', 'Fill'];
		const slider = page.getByRole('slider', { name: chinese ? '聊天内容宽度' : 'Chat content width' });
		const slot = page.locator('.ash-sessions-chat-slot.active');
		const column = slot.locator('.ash-chat-content-layout');
		const form = slot.locator('form.ash-chat-input-container');
		const open = async (index: number | string, search = false) => {
			await page.getByRole('button', { name: chinese ? '账户' : 'Accounts', exact: true }).click();
			await page.getByRole('menuitem', { name: chinese ? '设置' : 'Settings', exact: true }).click();
			if (search) await navigation.getByRole('searchbox').fill('@id:chat.maxContentWidth');
			else await navigation.getByRole('button', { name: chinese ? '外观' : 'Appearance', exact: true }).click();
			await row.scrollIntoViewIfNeeded();
			const button = row.getByRole('button', { name: chinese ? '管理聊天内容宽度' : 'Manage chat content width' });
			await expect(button).toHaveText(chinese ? '管理' : 'Manage');
			if (index === 1 && !search) await settings.locator('.ash-sessions-settings-page').screenshot({ path: testInfo.outputPath(`appearance-chat-width-${locale}.png`) });
			await button.click();
			await expect(settings).toBeHidden();
			await expect(slider).toBeFocused();
			await expect(slider).toHaveAttribute('aria-valuetext', typeof index === 'number' ? labels[index] : index);
		};
		await open(1);
		await expect(page.locator('.ash-chat-content-width-bar > span')).toHaveText(labels);
		await expect(page.locator('.ash-chat-content-width-bar button')).toHaveCount(0);
		const panelWidth = (await slot.boundingBox())!.width;
		await expect(form).toHaveCSS('width', '768px');
		await slider.press('ArrowLeft');
		await expect(form).toHaveCSS('width', '600px');
		await expect(slot.locator('.ash-session-pane')).toHaveCSS('--ash-chat-content-max-width', '600px');
		const track = (await slider.boundingBox())!;
		const y = track.y + track.height / 2;
		await page.mouse.move(track.x + 8, y);
		await page.mouse.down();
		try {
			await page.mouse.move(track.x + track.width * 0.42, y);
			await expect(form).toHaveCSS('width', '768px');
			await page.mouse.move(track.x + track.width - 1, y);
			await expect(column).toHaveCSS('--ash-chat-content-max-width', '100%');
			expect((await slot.boundingBox())!.width).toBe(panelWidth);
		} finally {
			await page.mouse.up();
		}
		await expect(slider).toBeFocused();
		await slider.press('ArrowLeft');
		await expect(form).toHaveCSS('width', '960px');
		await expect(slot.locator('.ash-session-pane')).toHaveCSS('--ash-chat-content-max-width', '960px');
		await page.screenshot({ path: testInfo.outputPath(`chat-content-width-${locale}.png`) });
		const editor = new Editor(form);
		await editor.element.click();
		await expect(slider).toHaveCount(0);
		await expect(editor.input).toBeFocused();
		await expect(settings).toBeHidden();
		await open(2, true);
		await page.locator('.ash-chat-content-width-bar > span').first().click();
		await expect(slider).toBeFocused();
		await expect(form).toHaveCSS('width', '600px');
		await slider.press('Escape');
		await expect(slider).toHaveCount(0);
		await expect(form).toHaveCSS('width', '960px');
		await expect(slot.locator('.ash-session-pane')).toHaveCSS('--ash-chat-content-max-width', '960px');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('chat.maxContentWidth', 840));
		await expect(form).toHaveCSS('width', '840px');
		await expect(slot.locator('.ash-session-pane')).toHaveCSS('--ash-chat-content-max-width', '840px');
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		await expect(column).toHaveCSS('--ash-session-centered-content-max-width', '840px');
		await expect(form).toHaveCSS('width', '840px');
		await open('840 px');
		await expect(page.locator('.ash-chat-content-width-custom')).toHaveText('840 px');
		await expect(slider).toHaveAttribute('max', '3');
		await slider.press('Tab');
		await expect(slider).toHaveCount(0);
		await expect(form).toHaveCSS('width', '840px');
		await open('840 px');
		await slider.press('End');
		await slider.press('Tab');
		await expect(slider).toHaveCount(0);
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await expect(column).toHaveCSS('--ash-chat-content-max-width', '100%');
		await expect(column).toHaveCSS('--ash-session-centered-content-max-width', '100%');
		await open(3);
		await slider.dblclick();
		await expect(slider).toHaveAttribute('aria-valuetext', labels[1]);
		await expect(column).toHaveCSS('--ash-chat-content-max-width', '768px');
		await slider.press('Tab');
		await expect(slider).toHaveCount(0);
		await open(1, true);
		await page.setViewportSize({ width: 660, height: 720 });
		const bar = page.locator('.ash-chat-content-width-bar');
		await expect.poll(() => bar.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
		await expect(slider).toBeFocused();
		await page.screenshot({ path: testInfo.outputPath(`chat-content-width-narrow-${locale}.png`) });
		await slider.press('Escape');
	});

	for (const locale of ['en', 'zh-CN']) test(`Sessions Desktop app switches follow-up message action with a segmented control (${locale})`, async () => {
		const { page, info: testInfo } = browserTests;
		const chinese = locale === 'zh-CN';
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/sessions.html?catalog&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.getByRole('button', { name: chinese ? '账户' : 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: chinese ? '设置' : 'Settings', exact: true }).click();
		const settings = page.locator('.ash-sessions-settings');
		const navigation = sessionsSettingsNavigation(settings);
		await navigation.getByRole('button', { name: chinese ? '桌面应用' : 'Desktop app', exact: true }).click();
		const chatGroup = settings.locator('[data-settings-tree-group-id="sessions.category.general.group.chat"]');
		const row = chatGroup.locator('[data-settings-item-id]').first();
		await expect(row).toHaveAttribute('data-settings-item-id', 'chat.requestQueuing.defaultAction');
		await row.scrollIntoViewIfNeeded();
		const control = row.getByRole('toolbar', { name: chinese ? '运行中发送消息' : 'Follow-up behavior', exact: true });
		const buttons = control.getByRole('button');
		const labels = chinese ? ['排队', '引导'] : ['Queue', 'Steer'];
		await expect(buttons).toHaveText(labels);
		await expect(buttons.nth(0)).toHaveAttribute('aria-pressed', 'false');
		await expect(buttons.nth(1)).toHaveAttribute('aria-pressed', 'true');
		await expect(control).toHaveClass(/\bash-segmented-control-measured\b/);
		const labelOverflow = await control.locator('.ash-segmented-control-label').evaluateAll(nodes => nodes.some(node => node.scrollWidth > node.clientWidth));
		expect(labelOverflow).toBe(false);
		const controlBox = (await control.boundingBox())!;
		expect(Math.round(controlBox.height)).toBe(28);
		await settings.locator('.ash-sessions-settings-page').screenshot({ path: testInfo.outputPath(`general-follow-up-action-${locale}.png`) });
		if (!chinese) {
			for (const theme of ['ash-dark', 'ash-high-contrast-light'] as const) {
				await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
				await settings.locator('.ash-sessions-settings-page').screenshot({ path: testInfo.outputPath(`general-follow-up-action-${theme}.png`) });
			}
			await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		}
		await buttons.nth(0).click();
		await expect(buttons.nth(0)).toHaveAttribute('aria-pressed', 'true');
		await expect(buttons.nth(1)).toHaveAttribute('aria-pressed', 'false');
		await navigation.getByRole('button', { name: chinese ? '外观' : 'Appearance', exact: true }).click();
		await navigation.getByRole('button', { name: chinese ? '桌面应用' : 'Desktop app', exact: true }).click();
		await expect(buttons.nth(0)).toHaveAttribute('aria-pressed', 'true');
		await buttons.nth(0).focus();
		await buttons.nth(0).press('ArrowRight');
		await expect(buttons.nth(1)).toBeFocused();
		await buttons.nth(1).press('Enter');
		await expect(buttons.nth(1)).toHaveAttribute('aria-pressed', 'true');
		await expect(buttons.nth(1)).toBeFocused();
		await navigation.getByRole('searchbox').fill('@id:chat.requestQueuing.defaultAction');
		const filteredControl = settings.locator('[data-settings-item-id="chat.requestQueuing.defaultAction"]').getByRole('toolbar', { name: chinese ? '运行中发送消息' : 'Follow-up behavior', exact: true });
		await expect(filteredControl).toBeVisible();
		await expect(filteredControl.getByRole('button').nth(1)).toHaveAttribute('aria-pressed', 'true');
	});

	test('Chinese project and recent headings follow the selected interface font', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?projectCreation&projectSidebarTree&pinnedProject=g-p-research&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const labels = page.locator('[data-part="sidebar"] :is([data-project-id="g-p-research"], [data-section="recent"]) > h3 .ash-sessions-list-section-label');
		await expect(labels).toHaveText(['Remote research', '未分组']);
		for (const font of ['ash-sans', 'system', 'ash-sans']) {
			await page.evaluate(value => window.ashSessionsIntegration.updateConfiguration('sessions.interfaceFontFamily', value), font);
			for (const label of await labels.all()) {
				if (font === 'system') await expect(label).not.toHaveCSS('font-family', /Ash Sans/);
				else await expect(label).toHaveCSS('font-family', /^"Ash Sans", "Ash Sans SC",/);
			}
		}
	});

	for (const locale of ['en', 'zh-CN']) test(`Sessions typography stays independent of IDE defaults (${locale})`, async function () {
		const { page, context, info: testInfo } = browserTests;
		const chinese = locale === 'zh-CN';
		await page.goto(`/sessions.html?catalog&search&multiHost&sessionMode=chat&pinnedProject=search-project&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const sessionsWindow = page.locator('.ash-sessions-window');
		const mac = await page.locator('.ash-workbench').getAttribute('data-os') === 'mac';
		const input = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor');
		const list = page.locator('.ash-sessions-list[data-mode="chat"]:visible');
		const draft = list.locator('[data-item^="untitled:"]');
		const saved = list.locator('[data-row-order-id]').filter({ hasText: 'Task from Host A' });
		await expect(sessionsWindow).toHaveCSS('font-size', '14px');
		await expect(sessionsWindow).toHaveCSS('--ash-fontSize-body2', '12px');
		await expect(sessionsWindow).toHaveCSS('--ash-fontSize-label2', '12px');
		await expect(draft).toHaveCount(0);
		await input.getByRole('textbox').focus();
		await page.keyboard.insertText('Typography draft');
		await expect(draft).toHaveCount(0);
		await expect(saved.locator('.ash-sessions-list-label')).toHaveCSS('font-size', '14px');
		await expect(page.getByRole('note')).toHaveCSS('font-size', '14px');
		await expect(page.getByRole('note').locator('p').first()).toHaveCSS('font-size', '14px');
		await expect(input).toHaveCSS('font-size', '14px');
		await expect(input).toHaveCSS('line-height', '21px');
		const accounts = page.getByRole('button', { name: chinese ? '账户' : 'Accounts', exact: true });
		const settingsAction = page.getByRole('menuitem', { name: chinese ? '设置' : 'Settings', exact: true });
		const settings = page.locator('.ash-sessions-settings');
		await accounts.click();
		await settingsAction.click();
		await sessionsSettingsNavigation(settings).getByRole('button', { name: chinese ? '外观' : 'Appearance', exact: true }).click();
		const foreground = settings.getByRole('button', { name: chinese ? '前景色' : 'Foreground color', exact: true });
		await foreground.click();
		const colorToolbar = page.locator('.ash-color-picker-heading').getByRole('toolbar');
		await expect(colorToolbar.getByRole('button', { name: chinese ? '重置设置' : 'Reset Setting', exact: true })).toBeVisible();
		await colorToolbar.getByRole('button', { name: chinese ? '关闭' : 'Close', exact: true }).click();
		await expect(foreground).toBeFocused();
		for (const name of chinese ? ['颜色', '字体', '聊天'] : ['Colors', 'Font', 'Chat']) {
			await expect(settings.getByRole('heading', { name, exact: true })).toBeVisible();
		}
		const search = sessionsSettingsNavigation(settings).getByRole('searchbox');
		const smoothing = settings.locator('[data-settings-item-id="workbench.fontAliasing"]');
		const terminalSmoothing = settings.locator('[data-settings-item-id="terminal.integrated.fontRendering"]');
		await expect(terminalSmoothing).toHaveCount(0);
		const windowsDesktop = await page.locator('.ash-workbench[data-os="windows"][data-runtime="electron"]').count() > 0;
		if (mac || windowsDesktop) {
			const toggle = smoothing.getByRole('switch', { name: chinese ? '灰度字体平滑' : 'Grayscale font smoothing', exact: true });
			await expect(toggle).toBeChecked({ checked: mac });
			await smoothing.locator('.ash-switch-track').click();
			await expect(toggle).toBeChecked({ checked: !mac });
			if (mac) await expect(sessionsWindow).toHaveCSS('-webkit-font-smoothing', 'auto');
			await toggle.press('Space');
			await expect(toggle).toBeChecked({ checked: mac });
			if (mac) await expect(sessionsWindow).toHaveCSS('-webkit-font-smoothing', 'antialiased');
		} else {
			await expect(smoothing).toHaveCount(0);
		}
		await search.fill('@id:chat.input.fontSize');
		const fontSize = settings.locator('[data-settings-item-id="chat.input.fontSize"]').getByRole('spinbutton');
		await expect(fontSize).toHaveValue('14');
		await fontSize.fill('18');
		await fontSize.press('Tab');
		await search.fill('');
		await search.press('Escape');
		await expect(settings).toBeHidden();
		await expect(input).toHaveCSS('font-size', '18px');
		await expect(input).toHaveCSS('line-height', '27px');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('chat.input.fontSize', undefined));
		await expect(input).toHaveCSS('font-size', '14px');
		await expect(input).toContainText('Typography draft');
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await expect(sessionsWindow).toHaveCSS('font-size', '14px');
			if (mac) {
				await expect(saved.locator('.ash-sessions-list-label')).toHaveCSS('-webkit-font-smoothing', 'antialiased');
				await expect(input).toHaveCSS('-webkit-font-smoothing', 'antialiased');
			}
			await expect(saved.locator('.ash-sessions-list-item')).toHaveCSS('height', '32px');
			await expect(list.locator('[data-project-id="search-project"] > h3 > button')).toHaveCSS('height', '32px');
			await expect(input).toHaveCSS('font-size', '14px');
			await expect(page.locator('[data-action-id="sessions.newSession"] button')).toHaveCSS('font-size', '14px');
		}
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		await page.screenshot({ path: testInfo.outputPath(`sessions-typography-${locale}.png`) });
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		await expect(page.locator('.ash-projects')).toHaveCSS('font-size', '14px');
		const projectToolbar = page.locator('[data-part="editor"] .ash-projects-view .ash-catalog-header').getByRole('toolbar', { name: chinese ? '项目操作' : 'Project actions', exact: true });
		await expect(projectToolbar.getByRole('button', { name: chinese ? '新建项目' : 'New project', exact: true })).toHaveCSS('font-size', '14px');
		await expect(page.locator('.ash-projects-view').getByRole('button', { name: 'Search project fixture', exact: true })).toHaveCSS('font-size', '14px');
		await accounts.click();
		await expect(settingsAction).toHaveCSS('font-size', '14px');
		await settingsAction.click();
		const appearance = chinese ? '外观' : 'Appearance';
		await sessionsSettingsNavigation(settings).getByRole('button', { name: appearance, exact: true }).click();
		const categoryTitle = settings.getByRole('heading', { name: chinese ? '颜色' : 'Colors', exact: true });
		await expect(categoryTitle).toHaveCSS('font-size', '15px');
		await expect(categoryTitle).toHaveCSS('font-weight', '600');
		await expect(categoryTitle).toHaveCSS('--ash-fontSize-body2', '12px');
		await expect(sessionsSettingsNavigation(settings).locator('[data-settings-category-id="account"]')).toHaveCount(0);
		await expect(sessionsSettingsNavigation(settings).getByRole('searchbox')).toHaveCSS('font-size', '14px');
		await sessionsSettingsNavigation(settings).getByRole('searchbox').fill('@id:sessions.backgroundColor');
		const dockSetting = settings.locator('[data-settings-item-id="sessions.backgroundColor"]');
		const title = dockSetting.locator('.ash-configuration-setting-title');
		const description = dockSetting.locator('.ash-configuration-setting-description:not([hidden])');
		await expect(title).toHaveCSS('font-weight', '400');
		for (const element of [title, description, dockSetting.getByRole('combobox')]) {
			await expect(element).toHaveCSS('font-size', '14px');
			await expect(element).toHaveCSS('letter-spacing', 'normal');
		}
		await page.screenshot({ path: testInfo.outputPath(`sessions-typography-settings-${locale}.png`) });
		const ide = await context.newPage();
		try {
			await ide.goto('/chatInput.html?inlineCode=1');
			await expect(ide.locator('.ash-chat-input-editor .stanza-editor')).toHaveCSS('font-size', '13px');
			await ide.evaluate(() => window.ashChatInputIntegration.setAgent({ name: 'Reviewer', description: 'Reviews changes.', sourceId: 'fixture' }));
			await expect(ide.locator('.ash-chat-input-agent-action')).toHaveCSS('font-size', '12px');
		} finally {
			await ide.close();
		}
	});
});
