import { expect, type Locator } from '@playwright/test';
import { suite, test } from 'mocha';
import { expectInlineInput } from '../../../../../test/automation/inlineEdit.js';
import { Editor } from '../../../../../test/automation/editor.js';
import { QuickAccess } from '../../../../../test/automation/quickaccess.js';
import { useBrowserTests } from '../../../../../test/unit/browser/context.js';
import type { } from '../../../../../test/fixtures/browser/sessions.page.js';
import { defaultSidebarWidth } from '../../browser/layoutPolicy.js';
import { checkSessionsErrors, openSessionsPage } from './sessionsBrowserTest.js';
import { expectMenuSurface } from './sessionsLayoutAssertions.js';

suite('Sessions native titlebar layout', () => {
	const browser = useBrowserTests();
	async function expectNoTitlebarSeparator(sessions: Locator): Promise<void> {
		await expect(sessions).toHaveCSS('content', 'none', { pseudo: 'after' });
		await expect(browser.page.locator('.ash-sessions-titlebar-frame')).toHaveCSS('content', 'none', { pseudo: 'before' });
		await expect(browser.page.locator('.ash-sessions-workbench-layout')).toHaveCSS('content', 'none', { pseudo: 'after' });
	}

	async function expectTitlebarSeparator(part: Locator, titlebar: Locator, frame?: Locator): Promise<void> {
		await expect(browser.page.locator('.ash-sessions-workbench-layout')).toHaveCSS('content', 'none', { pseudo: 'after' });
		if (!frame) await expect(browser.page.locator('.ash-sessions-titlebar-frame')).toHaveCSS('content', 'none', { pseudo: 'before' });
		const bar = (await titlebar.boundingBox())!;
		const pane = (await part.boundingBox())!;
		await expect.poll(() => (frame ?? part).evaluate((element, pseudo) => {
			const line = getComputedStyle(element, pseudo);
			const bounds = element.getBoundingClientRect();
			return {
				left: bounds.left + parseFloat(line.left), right: bounds.right - parseFloat(line.right),
				bottom: bounds.top + parseFloat(line.top) + parseFloat(line.height),
				width: parseFloat(line.width),
				stroke: line.borderBottomWidth, style: line.borderBottomStyle,
				visible: line.borderBottomColor !== 'rgba(0, 0, 0, 0)',
			};
		}, frame ? '::before' : '::after')).toEqual({
			left: pane.x, right: pane.x + pane.width, width: pane.width, bottom: bar.y + bar.height,
			stroke: '1px', style: 'solid', visible: true,
		});
	}

	async function clickBlankTitlebar(titlebar: Locator): Promise<void> {
		const bounds = (await titlebar.boundingBox())!;
		await browser.page.mouse.click(bounds.x + bounds.width * 0.8, bounds.y + bounds.height / 2);
	}

	async function expectTitlebarDismissal(open: () => Promise<void>, target: Locator): Promise<void> {
		const { page } = browser;
		await page.locator('.ash-workbench').evaluate(element => element.setAttribute('data-runtime', 'electron'));
		const titlebar = page.locator('.ash-sessions-titlebar');
		const content = titlebar.locator('.ash-sessions-titlebar-session-content');
		await titlebar.evaluate(element => element.classList.add('ash-electron-titlebar'));
		const regions = [titlebar, content, titlebar.locator('.ash-sessions-titlebar-editor-region'), page.locator('.ash-sessions-auxiliarybar-frame')];
		for (const region of regions) await expect(region).toHaveCSS('-webkit-app-region', 'drag');
		await open();
		await expect(target).toBeVisible();
		for (const region of regions) await expect(region).toHaveCSS('-webkit-app-region', 'no-drag');
		// Electron consumes clicks in draggable regions.
		await clickBlankTitlebar(titlebar);
		await expect(target).toBeHidden();
		for (const region of regions) await expect(region).toHaveCSS('-webkit-app-region', 'drag');
	}

	async function openProject(): Promise<Locator> {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&chatProject');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		await page.locator('.ash-projects-view').getByRole('button', { name: 'Chat project', exact: true }).click();
		return page.getByRole('navigation', { name: 'Project breadcrumbs' });
	}

	test('the breadcrumb separator spans the page and disappears on the project list', async () => {
		const { page } = browser;
		const trail = await openProject();
		await expect(trail).toBeVisible();
		const frame = page.locator('.ash-sessions-titlebar-frame');
		const editor = page.locator('[data-part="editor"]');
		const titlebar = page.locator('[data-part="titlebar"]');
		await expectTitlebarSeparator(editor, titlebar, frame);
		await frame.locator('[data-action-id="ash.sessions.toggleSidebar"] button').click();
		await expect(page.locator('[data-part="sidebar"]')).toBeHidden();
		await expectTitlebarSeparator(editor, titlebar, frame);
		await trail.getByRole('button', { name: 'Projects', exact: true }).click();
		await expect(frame).toHaveCSS('content', 'none', { pseudo: 'before' });
	});

	test('clicking the titlebar dismisses project rename, picker and menu and restores window dragging', async () => {
		const { page } = browser;
		const trail = await openProject();
		const current = trail.locator('[aria-current="page"]');
		const input = trail.getByRole('textbox', { name: 'Project name' });
		await expectTitlebarDismissal(async () => {
			await current.dblclick();
			await input.fill('Uncommitted name');
		}, input);
		await expect(current).toHaveText('Chat project');
		const switcher = trail.getByRole('button', { name: 'Switch project' });
		await expectTitlebarDismissal(() => switcher.click(), page.getByRole('searchbox', { name: 'Search projects' }));
		await expect(switcher).toHaveAttribute('aria-expanded', 'false');
		await expectTitlebarDismissal(() => trail.getByRole('button', { name: 'Project menu' }).click(), page.getByRole('menu').last());
	});

	test('clicking the titlebar dismisses the Code session menu and restores window dragging', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		const more = page.locator('.ash-sessions-titlebar .ash-sessions-titlebar-more');
		await more.click();
		await expect(more).toHaveAttribute('aria-expanded', 'true');
		await more.click();
		await expect(more).toHaveAttribute('aria-expanded', 'false');
		await expect(page.getByRole('menu')).toBeHidden();
		await expectTitlebarDismissal(() => more.click(), page.getByRole('menu').last());
	});

	test('clicking the titlebar cancels a sidebar rename after the context menu closes', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sessionMode=chat');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const sidebar = page.locator('[data-part="sidebar"]');
		const session = sidebar.getByRole('button', { name: 'Task from Host A', exact: true });
		const input = sidebar.getByRole('textbox', { name: 'Session name' });
		await expectTitlebarDismissal(async () => {
			await session.click({ button: 'right' });
			await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
			await expectInlineInput(input);
			await input.fill('Cancelled');
		}, input);
		await expect(session).toBeVisible();
	});

	test('clicking the titlebar dismisses page search and a dialog that accepts outside clicks', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?search');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const toolbar = page.locator('.ash-projects-view').getByRole('toolbar', { name: 'Project actions', exact: true });
		await expectTitlebarDismissal(() => toolbar.getByRole('button', { name: 'Search projects' }).click(), toolbar.getByRole('searchbox'));
		await expectTitlebarDismissal(async () => {
			await toolbar.getByRole('button', { name: 'New project', exact: true }).click();
			await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).focus();
		}, page.getByRole('dialog', { name: 'Create a project' }));
	});

	test('clicking the settings modal header blurs search without clearing it', async () => {
		const { page } = browser;
		await page.goto('/sessions.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-workbench').evaluate(element => element.setAttribute('data-runtime', 'electron'));
		await page.getByRole('button', { name: 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
		const header = dialog.locator('.ash-modal-editor-header');
		const search = dialog.locator('.ash-sessions-settings-search input[type="search"]');
		await search.fill('theme');
		await expect(search).toBeFocused();
		await expect(header).toHaveCSS('-webkit-app-region', 'none');
		await clickBlankTitlebar(header);
		await expect(dialog).toBeFocused();
		await expect(search).toHaveValue('theme');
		await expect(header).toHaveCSS('-webkit-app-region', 'none');
	});

	test('the composer keeps window dragging available until a picker opens', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&catalog&search&projectPicker&environmentSetup');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('[data-action-id="sessions.newSession"] button').click();
		const chat = page.locator('.ash-sessions-chat-slot.active .ash-chat');
		await new Editor(chat.locator('.ash-chat-input-editor')).waitForEditorFocus();
		await expectTitlebarDismissal(async () => {
			await chat.locator('.ash-sessions-environment-picker').press('Enter');
			await page.locator('.ash-sessions-environment-menu').getByRole('menuitemradio').first().focus();
		}, page.locator('.ash-sessions-environment-menu'));
	});

	test('Code keeps one titlebar separator across the conversation and Session Rail', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const conversation = page.locator('.ash-sessions-chat-slot[data-conversation-kind="code"].active:visible');
		const sessions = page.locator('[data-part="sessions"]');
		const titlebar = page.locator('[data-part="titlebar"]');
		const separatorWidth = () => conversation.evaluate(element => getComputedStyle(element, '::before').borderTopWidth);
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await expect(conversation.locator('[data-session-id]')).toBeVisible();
		await expectTitlebarSeparator(sessions, titlebar);
		await expect.poll(separatorWidth).toBe('0px');
		await page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Toggle session information', exact: true }).click();
		const rail = conversation.getByRole('complementary', { name: 'Session information', exact: true });
		await expect(rail).toBeVisible();
		const indicator = rail.locator('[data-ash-icon-id="chevron-right"]').first();
		await expect(indicator).toBeVisible();
		await expect(indicator).toHaveCSS('font-size', '16px');
		await expectTitlebarSeparator(sessions, titlebar);
		await expect.poll(separatorWidth).toBe('0px');
		await page.locator('[data-action-id="sessions.newSession"] button').click();
		await expectNoTitlebarSeparator(sessions);
	});

	async function expectCloseSurface(tab: Locator): Promise<void> {
		const surface = await tab.evaluate(element => getComputedStyle(element).backgroundColor);
		const actions = tab.locator('.ash-tab-actions');
		const layer = await actions.evaluate(element => getComputedStyle(element).backgroundImage);
		expect(layer).toContain(surface);
		await expect(actions).toHaveCSS('background-image', layer, { pseudo: 'before' });
	}

	async function expectTitleClearOfClose(tab: Locator): Promise<void> {
		const gap = await tab.evaluate(element => {
			// A text range includes characters hidden by the ellipsis on narrow tabs.
			const text = element.querySelector('.ash-icon-label-text')!;
			const actions = element.querySelector('.ash-tab-actions')!;
			const fade = parseFloat(getComputedStyle(actions, '::before').width);
			return actions.getBoundingClientRect().left - fade - text.getBoundingClientRect().right;
		});
		expect(gap).toBeGreaterThanOrEqual(0);
	}

	for (const ready of [false, true]) {
		test(`new Code sessions leave terminal tabs in their original session (workspace ${ready ? 'ready' : 'pending'})`, async () => {
			const { page } = browser;
			await page.goto(`/sessions.html?multiHost&emptyEditorArea&locale=zh-CN${ready ? '&threadWorkspace' : ''}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			const session = page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true });
			await session.click();
			await expect(session).toHaveAttribute('aria-current', 'page');
			await page.evaluate(() => window.ashSessionsIntegration.openTerminalTab!('Shell'));
			const tab = page.getByRole('tab', { name: 'Shell', exact: true });
			await expect(tab).toBeVisible();
			await tab.hover();
			await page.locator('[data-part="titlebar"]').screenshot({ path: browser.info.outputPath('shell-hover.png') });
			const draft = page.locator('[data-action-id="sessions.newSession"] button');
			await draft.click();
			await expect(draft).toHaveAttribute('aria-current', 'page');
			await expect(tab).toBeHidden();
			// Reopening a saved layout waits for the thread directory.
			if (!ready) return;
			await session.click();
			await expect(draft).not.toHaveAttribute('aria-current');
			await expect(tab).toBeVisible();
		});
	}

	test('pill terminal tabs fade the close background without changing width', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?emptyEditorArea');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(async () => {
			await window.ashSessionsIntegration.openTerminalTab!();
		});
		const titlebar = page.locator('[data-part="titlebar"]');
		const label = titlebar.getByRole('tab', { name: 'Fixture Terminal', exact: true });
		const tab = titlebar.locator('.ash-tab.checked');
		const close = titlebar.getByRole('button', { name: 'Close Fixture Terminal', exact: true });
		await expect(label).toBeVisible();
		await expect(label.locator('.ash-icon-label-icon > .ash-icon')).toHaveAttribute('data-ash-icon-id', 'terminal');
		await expect(label.locator('.ash-icon-label-icon > .ash-icon')).toHaveCSS('font-size', '20px');
		await expect(tab).toHaveCSS('border-radius', '8px');
		await expect(tab).toHaveCSS('box-shadow', /inset/u);
		await expect(close).toBeHidden();
		await expect(label).toHaveCSS('mask-image', 'none');
		const idle = (await tab.boundingBox())!;
		const bar = (await titlebar.boundingBox())!;
		expect(bar.height).toBe(44);
		expect(idle.height).toBe(32);
		expect(idle.y - bar.y).toBe(6);
		expect(bar.y + bar.height - idle.y - idle.height).toBe(6);
		expect(idle.x - (await page.locator('[data-part="editor"]').boundingBox())!.x).toBeCloseTo(8, 0);
		expect(await label.boundingBox()).toEqual(idle);
		const selectedBackground = await tab.evaluate(element => getComputedStyle(element).backgroundColor);
		await label.hover();
		await expect(tab).toHaveCSS('background-color', selectedBackground);
		await expect(label).toHaveCSS('mask-image', 'none');
		const actions = tab.locator('.ash-tab-actions');
		await expectCloseSurface(tab);
		await expect(actions).toHaveCSS('mask-image', /linear-gradient/u, { pseudo: 'before' });
		await expect(actions).toHaveCSS('width', '4px', { pseudo: 'before' });
		await expect(actions).toHaveCSS('border-top-right-radius', '4px');
		const overlay = (await actions.boundingBox())!;
		await expectTitleClearOfClose(tab);
		expect(overlay.y).toBe(idle.y + 1);
		expect(overlay.height).toBe(idle.height - 2);
		expect(await label.evaluate((element, point) => element.contains(document.elementFromPoint(point.x, point.y)),
			{ x: overlay.x - 8, y: overlay.y + overlay.height / 2 })).toBe(true);
		expect(await tab.boundingBox()).toEqual(idle);
		expect(await label.boundingBox()).toEqual(idle);
		expect(await horizontalGap(label.locator('.ash-icon-label-text'), close)).toBe(4);
		await expect(close).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await close.hover();
		await expect(close).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		const tooltip = page.locator('.ash-hover-compact');
		await expect(tooltip.locator('.ash-hover-action > span').first()).toHaveText('Close');
		await expect(tooltip.locator('.ash-keybinding-label-keycap kbd')).toHaveText([process.platform === 'darwin' ? '⌘' : 'Ctrl', 'W']);
		const closeBounds = (await close.boundingBox())!;
		expect(closeBounds).toMatchObject({ width: 24, height: 24 });
		expect(closeBounds.y - idle.y).toBe(4);
		expect(idle.y + idle.height - closeBounds.y - closeBounds.height).toBe(4);
		expect(idle.x + idle.width - closeBounds.x - closeBounds.width).toBe(4);
		await expect(close).toHaveCSS('border-radius', '6px');
		const closeIcon = close.locator('.ash-icon');
		await expect(closeIcon).toHaveCSS('font-size', '16px');
		expect(await closeIcon.boundingBox()).toMatchObject({ width: 16, height: 16 });
		await page.mouse.move(0, 100);
		await expect(close).toBeHidden();
		await label.focus();
		await expect(close).toBeVisible();
	});

	test('Sessions editor tabs share Modern UI colors and keep the close fade on the tab surface', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const titlebar = page.locator('[data-part="titlebar"]');
		const editor = page.locator('[data-part="editor"]');
		await titlebar.getByRole('button', { name: 'Toggle Side Panel', exact: true }).click();
		await editor.locator('.ash-empty-editor-group-add-tab:visible').getByRole('button', { name: 'Files', exact: true }).press('Enter');
		await editor.locator('.ash-empty-file-editor').getByRole('button', { name: 'New File', exact: true }).press('Enter');
		await page.mouse.move(0, 100);
		const active = titlebar.locator('.ash-tab.checked');
		const inactive = titlebar.locator('.ash-tab:not(.checked)');
		const setColors = (colors: Record<string, string>) => page.evaluate(colors =>
			window.ashSessionsIntegration.updateConfiguration('workbench.colorCustomizations', colors), colors);
		await expect(active).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.experimental.modernUIEditorTabStyle', 'connected'));
		await expect(active).toHaveCSS('border-radius', '8px');
		const original = await active.evaluate(tab => getComputedStyle(tab).backgroundColor);
		const bounds = await active.boundingBox();
		const shared = { 'modernTab.activeBackground': '#234567', 'modernTab.activeForeground': '#f1f2f3' };
		await setColors(shared);
		await expect(active).toHaveCSS('background-color', 'rgb(35, 69, 103)');
		await expect(active.getByRole('tab')).toHaveCSS('color', 'rgb(241, 242, 243)');
		await setColors({
			...shared,
			'modernEditorTab.activeBackground': '#192e60',
			'modernEditorTab.activeForeground': '#c1d2e3',
			'modernEditorTab.inactiveBackground': '#182838',
			'modernEditorTab.hoverBackground': '#345678',
			'modernEditorTab.activeHoverBackground': '#345679',
			'modernEditorTab.hoverForeground': '#f5f6f7',
			'modernEditorTab.activeHoverActionBackground': '#456789',
			'modernEditorTab.hoverActionBackground': '#567890',
		});
		await expect(active).toHaveCSS('background-color', 'rgb(25, 46, 96)');
		await expect(active.getByRole('tab')).toHaveCSS('color', 'rgb(193, 210, 227)');
		await expect(inactive).toHaveCSS('background-color', 'rgb(24, 40, 56)');
		for (const [tab, surface, action] of [
			[active, 'rgb(52, 86, 121)', 'rgb(69, 103, 137)'],
			[inactive, 'rgb(52, 86, 120)', 'rgb(86, 120, 144)'],
		] as const) {
			await tab.hover();
			await expect(tab).toHaveCSS('background-color', surface);
			await expect(tab.getByRole('tab')).toHaveCSS('color', 'rgb(245, 246, 247)');
			await expectCloseSurface(tab);
			await expect(tab.locator('.ash-tab-close-action button')).toHaveCSS('background-color', action);
		}
		await setColors({ 'modernEditorTab.hoverBackground': '#12345680' });
		await expect(inactive).toHaveCSS('background-color', /rgba\(18, 52, 86,/u);
		// Sample the same row above the text and icon, on either side of the fade.
		const screenshot = await inactive.screenshot({ scale: 'css' });
		const maxChannelDifference = await inactive.evaluate(async (tab, png) => {
			const image = new Image();
			image.src = `data:image/png;base64,${png}`;
			await image.decode();
			const canvas = document.createElement('canvas');
			canvas.width = image.width;
			canvas.height = image.height;
			const context = canvas.getContext('2d')!;
			context.drawImage(image, 0, 0);
			const close = tab.querySelector('.ash-tab-actions')!.getBoundingClientRect();
			const x = Math.round(close.left - tab.getBoundingClientRect().left);
			const surface = context.getImageData(x - 20, 3, 1, 1).data;
			const overlay = context.getImageData(x + 6, 3, 1, 1).data;
			return Math.max(...Array.from(surface, (channel, index) => Math.abs(channel - overlay[index]!)));
		}, screenshot.toString('base64'));
		// Solid fills and gradients can round the same blended channel one level apart.
		expect(maxChannelDifference).toBeLessThanOrEqual(1);
		await page.mouse.move(0, 100);
		await setColors({});
		await expect(active).toHaveCSS('background-color', original);
		await expect(inactive).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		expect(await active.boundingBox()).toEqual(bounds);
	});

	test('terminal actions follow hosted tabs across panel sizes and leave no second header', async () => {
		const { page, info } = browser;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?emptyEditorArea');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(async () => {
			await window.ashSessionsIntegration.openTerminalTab!();
		});
		const titlebar = page.locator('[data-part="titlebar"]');
		const actions = titlebar.locator('.ash-editor-title-actions');
		const more = actions.getByRole('button', { name: 'More Actions', exact: true });
		const editor = page.locator('[data-part="editor"]');
		const assertHeader = async (name: string) => {
			const toggle = titlebar.getByRole('button', { name, exact: true });
			await expect(more).toBeVisible();
			await expect(editor.locator('.ash-editor-title-control:visible')).toHaveCount(0);
			await expectTitlebarSeparator(editor, titlebar);
			await expect(titlebar.locator('.ash-editor-header-layout')).toHaveCSS('border-inline-start-width', '1px', { pseudo: 'before' });
			const button = (await more.boundingBox())!;
			const panel = (await toggle.boundingBox())!;
			expect(button.x + button.width).toBeLessThan(panel.x);
			expect(button.y + button.height / 2).toBe(panel.y + panel.height / 2);
			return toggle;
		};
		const maximize = await assertHeader('Maximize Side Panel');
		await titlebar.screenshot({ path: info.outputPath('terminal-actions.png') });
		await more.press('Enter');
		await expect(page.getByRole('menuitem', { name: 'Clear', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(more).toBeFocused();
		// A tab that fills the panel leaves no space for its actions beside the window controls.
		await page.evaluate(async width => {
			const update = window.ashSessionsIntegration.updateConfiguration;
			await update('workbench.editor.tabSizingFixedMaxWidth', width);
			await update('workbench.editor.tabSizingFixedMinWidth', width);
			await update('workbench.editor.tabSizing', 'fixed');
		}, Math.ceil((await editor.boundingBox())!.width));
		await expect(editor.locator('.ash-editor-title-actions').getByRole('button', { name: 'More Actions', exact: true })).toBeFocused();
		await expect(actions).toHaveCount(0);
		await expect(editor).toHaveCSS('border-bottom-width', '0px', { pseudo: 'after' });
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.editor.tabSizing', 'fit'));
		await expect(more).toBeFocused();
		await maximize.click();
		const restore = await assertHeader('Restore Side Panel Size');
		await restore.click();
		await assertHeader('Maximize Side Panel');
		await titlebar.getByRole('tab', { name: 'Fixture Terminal', exact: true }).hover();
		await titlebar.getByRole('button', { name: 'Close Fixture Terminal', exact: true }).click();
		await expect(actions).toHaveCount(0);
	});

	test('Chat reserves the editor side of the titlebar without moving conversation content across its divider', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?emptyEditorArea&multiHost&sessionMode=chat&sidebarGroups&projectPicker');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const sessions = page.locator('[data-part="sessions"]');
		const titlebar = page.locator('[data-part="titlebar"]');
		const newChat = page.locator('[data-action-id="sessions.newSession"] button');
		await newChat.click();
		await expectNoTitlebarSeparator(sessions);
		await page.locator('[data-part="sidebar"]').getByRole('button', { name: 'Task from Host B', exact: true }).click();
		await expect(titlebar.locator('.ash-sessions-titlebar-conversation-title')).toHaveText('Task from Host B');
		await expectTitlebarSeparator(sessions, titlebar);
		await page.evaluate(() => window.ashSessionsIntegration.showEmptyEditorArea!());
		const editor = page.locator('[data-part="editor"]');
		const editorRegion = titlebar.locator('.ash-sessions-titlebar-editor-region');
		const conversationTitle = titlebar.locator('.ash-sessions-titlebar-session-content');
		await expect(editor).toBeVisible();
		await expect(editorRegion).toBeVisible();
		await expect.poll(async () => (await editorRegion.boundingBox())!.x - (await editor.boundingBox())!.x).toBeCloseTo(0, 0);
		await expectTitlebarSeparator(sessions, titlebar);
		await expect(conversationTitle).toHaveCSS('border-bottom-width', '0px');
		const title = (await conversationTitle.boundingBox())!;
		const bar = (await titlebar.boundingBox())!;
		expect(title.y + title.height).toBe(bar.y + bar.height);
		expect(title.x + title.width).toBeLessThanOrEqual((await editor.boundingBox())!.x);
		await newChat.click();
		await expectNoTitlebarSeparator(sessions);
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`maximized Chat extends the editor under the titlebar and keeps tools below it in ${locale}`, async () => {
			const { page } = browser;
			await page.setViewportSize({ width: 1440, height: 900 });
			await page.goto(`/sessions.html?emptyEditorArea&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.evaluate(() => window.ashSessionsIntegration.showEmptyEditorArea!(false));
			const titlebar = page.locator('[data-part="titlebar"]');
			const editor = page.locator('[data-part="editor"]');
			const editorRegion = titlebar.locator('.ash-sessions-titlebar-editor-region');
			const conversation = titlebar.locator('.ash-sessions-titlebar-session-content');
			const expectEditorBelowTitlebar = () => expect.poll(async () => {
				const bar = (await titlebar.boundingBox())!;
				const surface = (await editor.boundingBox())!;
				const tools = (await editor.locator(':scope > .ash-workbench-part-content').boundingBox())!;
				return [surface.y - bar.y, tools.y - bar.y - bar.height, surface.y + surface.height - tools.y - tools.height];
			}).toEqual([0, 0, 0]);
			await expect(conversation).toBeHidden();
			await expect(editorRegion.getByRole('button', { name: locale === 'zh-CN' ? '添加标签页' : 'Add Tab', exact: true })).toBeVisible();
			await expectEditorBelowTitlebar();
			const accounts = page.getByRole('button', { name: locale === 'zh-CN' ? '账户' : 'Accounts', exact: true });
			await accounts.press('Enter');
			await expect(page.getByRole('menuitem', { name: locale === 'zh-CN' ? '打开 IDE' : 'Open IDE', exact: true })).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(accounts).toBeFocused();
			await expectEditorBelowTitlebar();
			for (const width of [900, 640]) {
				await page.setViewportSize({ width, height: 900 });
				await expectEditorBelowTitlebar();
				await expect(editor).toBeInViewport({ ratio: 1 });
			}
			await page.evaluate(() => window.ashSessionsIntegration.showEmptyEditorArea!(true));
			await expect(conversation).toBeVisible();
			await expect(conversation.getByRole('toolbar', { name: locale === 'zh-CN' ? '会话标题' : 'Session title', exact: true })
				.locator('[data-action-id="sessions.showSessionsPicker"] .ash-sessions-titlebar-widget')).toBeVisible();
		});
	}

	async function expectCenteredTitlebarIcon(button: Locator, size = 28): Promise<void> {
		await expect(button).toBeVisible();
		const bounds = (await button.boundingBox())!;
		expect(bounds.width).toBe(size);
		expect(bounds.height).toBe(size);
		const icon = button.locator('.ash-icon:visible');
		await expect(icon).toHaveCSS('font-family', '"Ash UI Variable"');
		await expect(icon).toHaveCSS('font-size', '20px');
		await expect(icon).toHaveCSS('font-weight', '400');
		const glyph = (await icon.boundingBox())!;
		expect(glyph.x + glyph.width / 2).toBeCloseTo(bounds.x + bounds.width / 2, 0);
		expect(glyph.y + glyph.height / 2).toBeCloseTo(bounds.y + bounds.height / 2, 0);
	}

	async function openSidePaneFixture() {
		const { page } = browser;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost&emptyEditorArea');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const mode = page.locator('.ash-window-mode-control');
		const toggle = page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Toggle Side Panel', exact: true });
		const conversation = page.locator('[data-part="sessions"]');
		const editor = page.locator('[data-part="editor"]');
		const expectSplit = async (share: number) => {
			await expect(editor).toBeVisible();
			await expect.poll(async () => {
				const chat = (await conversation.boundingBox())!;
				const panel = (await editor.boundingBox())!;
				return Math.abs(panel.width - (chat.width + panel.width) * share);
			}).toBeLessThanOrEqual(1);
		};
		const dragSplit = async (share: number) => {
			const panel = (await editor.boundingBox())!;
			const chat = (await conversation.boundingBox())!;
			const y = panel.y + panel.height / 2;
			await page.mouse.move(panel.x, y);
			await page.mouse.down();
			await page.mouse.move(chat.x + (chat.width + panel.width) * (1 - share), y, { steps: 5 });
			await page.mouse.up();
			await expectSplit(share);
		};
		const resetSplit = async () => {
			const panel = (await editor.boundingBox())!;
			await page.mouse.dblclick(panel.x, panel.y + panel.height / 2);
		};
		const trigger = page.locator('.ash-editor-header-layout:visible [data-action-id="sessions.toggleSessionPart"] button');
		return { page, mode, toggle, trigger, editor, expectSplit, dragSplit, resetSplit };
	}

	async function horizontalGap(first: Locator, second: Locator): Promise<number> {
		const left = (await first.boundingBox())!;
		return (await second.boundingBox())!.x - left.x - left.width;
	}

	async function setWindowControls(os: 'windows' | 'mac', right = os === 'windows' ? 138 : 0) {
		await browser.page.locator('.ash-workbench').evaluate((root, { os, right }) => {
			root.dataset.os = os;
			root.dataset.runtime = 'electron';
			const bar = root.querySelector<HTMLElement>('.ash-sessions-titlebar')!;
			bar.classList.add('ash-electron-titlebar');
			bar.style.setProperty('--ash-titlebar-controls-leftInset', os === 'mac' ? '84px' : '0px');
			bar.style.setProperty('--ash-titlebar-controls-rightInset', `${right}px`);
		}, { os, right });
	}

	async function openToolTabs(os: 'windows' | 'mac', width: number, session: 'task' | 'draft' = 'task') {
		const { page } = browser;
		await page.setViewportSize({ width, height: 800 });
		await page.goto(`/sessions.html?multiHost&changesMenu=long&threadWorkspace&treeSearch&emptyEditorArea${session === 'draft' ? '&homeEffect' : ''}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		if (session === 'task') await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		else await page.locator('[data-action-id="sessions.newSession"] button').click();
		await setWindowControls(os);
		const quickAccess = new QuickAccess(page);
		await quickAccess.runCommand('workbench.action.agentSessions.newFileTab');
		await quickAccess.runCommand('workbench.agentSessions.action.viewChanges');
		const editor = page.locator('[data-part="editor"]');
		const titlebar = page.locator('[data-part="titlebar"]');
		const changes = page.getByRole('tab', { name: /^Changes\b/u });
		const files = page.getByRole('tab', { name: 'Files', exact: true });
		const groups = editor.locator('.ash-editor-group:visible');
		await expect(groups).toHaveCount(1);
		await expect(changes).toHaveAttribute('aria-selected', 'true');
		const preview = page.locator('.ash-editor-drop-indicator');
		const drag = async (tab: Locator, side: 'left' | 'right' | 'bottom', group = groups) => {
			const source = (await tab.boundingBox())!;
			const target = (await group.boundingBox())!;
			await page.mouse.move(source.x + source.width / 3, source.y + source.height / 2);
			await page.mouse.down();
			const x = side === 'bottom' ? 0.5 : side === 'left' ? 0.07 : 0.93;
			await page.mouse.move(target.x + target.width * x, target.y + target.height * (side === 'bottom' ? 0.93 : 0.5), { steps: 14 });
		};
		return { editor, titlebar, changes, files, groups, preview, drag };
	}

	test('Code fit tabs use hidden close space without resizing the row on hover', async () => {
		const { page } = browser;
		const { titlebar, files, changes } = await openToolTabs('windows', 1230);
		await page.mouse.move(0, 200);
		await expect(titlebar.getByRole('tab')).toHaveText(['Files', 'Changes']);
		const text = changes.locator('.ash-icon-label-text');
		await expect.poll(() => text.evaluate(node => node.clientWidth > 0 && node.scrollWidth <= node.clientWidth)).toBe(true);
		const before = await changes.boundingBox();
		const first = await files.boundingBox();
		await changes.hover();
		await expect(titlebar.getByRole('button', { name: 'Close Changes', exact: true })).toBeVisible();
		await expectTitleClearOfClose(titlebar.locator('.ash-tab.checked'));
		expect(await changes.boundingBox()).toEqual(before);
		expect(await files.boundingBox()).toEqual(first);
		await page.setViewportSize({ width: 1680, height: 800 });
		await files.hover();
		const close = titlebar.getByRole('button', { name: 'Close Files', exact: true });
		await expect(close).toBeVisible();
		expect(await horizontalGap(files.locator('.ash-icon-label-text'), close)).toBe(4);
	});

	test('Code budgets the next active tab even when it was in More Tabs before the split', async () => {
		const { page } = browser;
		const { titlebar, editor, groups, changes, drag } = await openToolTabs('windows', 1296);
		const name = 'build-a-long-terminal-instance-with-a-descriptive-title.sh';
		await page.evaluate(title => window.ashSessionsIntegration.openTerminalTab!(title), name);
		const terminal = page.getByRole('tab', { name, exact: true });
		await expect(terminal).toBeVisible();
		await expect(titlebar.getByRole('button', { name: 'More Tabs', exact: true })).toBeVisible();
		await expect(changes).toHaveCount(0);
		await drag(terminal, 'left');
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
		await expect(editor.getByRole('tab')).toHaveText([name, 'Files', 'Changes']);
		await expect(changes).toHaveAttribute('aria-selected', 'true');
		await expect(titlebar.getByRole('tab')).toHaveCount(0);

		// A fixed width larger than the whole column cannot push either the
		// active tab's close button or More Tabs under the group actions.
		await page.evaluate(async () => {
			const update = window.ashSessionsIntegration.updateConfiguration;
			await update('workbench.editor.tabSizingFixedMaxWidth', 340);
			await update('workbench.editor.tabSizingFixedMinWidth', 340);
			await update('workbench.editor.tabSizing', 'fixed');
		});
		await expect(editor.getByRole('tab')).toHaveText([name, 'Changes']);
		await expect(editor.getByRole('button', { name: 'More Tabs', exact: true })).toBeInViewport({ ratio: 1 });
		for (const tab of [terminal, changes]) {
			await tab.hover();
			await expect(tab).toBeInViewport({ ratio: 1 });
			await expect(tab.locator('..').locator('.ash-tab-close-action')).toBeInViewport({ ratio: 1 });
		}
	});

	test('Code keeps the Changes toolbar out of group drags with hosted and local tabs', async () => {
		const { page } = browser;
		const { editor, titlebar, files, groups, preview, drag } = await openToolTabs('windows', 1296);
		const dragToolbar = async (group: Locator) => {
			await drag(group.locator('.ash-editor-group-header'), 'right', groups.first());
			try {
				await expect(editor.locator('.ash-editor-drop-overlay')).toHaveCount(0);
				await expect(preview).toBeHidden();
			} finally {
				await page.mouse.up();
			}
		};
		await expect(titlebar.getByRole('tab')).toHaveCount(2);
		await dragToolbar(groups);
		await drag(files, 'left');
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
		await expect(editor.locator('.ash-editor-local-tabs:visible')).toHaveCount(2);
		await dragToolbar(groups.last());
		await expect(groups).toHaveCount(2);
	});

	test('Code splits Files to the left, gives each group its own tab row and restores both to a wide Windows titlebar', async () => {
		const { page } = browser;
		const { editor, titlebar, files, changes, groups, preview, drag } = await openToolTabs('windows', 1296);
		const original = (await editor.boundingBox())!;
		await expect(titlebar.getByRole('tab')).toHaveText(['Files', 'Changes']);
		await editor.getByRole('button', { name: 'Toggle File List', exact: true }).click();
		const list = editor.locator('.ash-multi-diff-file-list');
		await expect(list).toBeVisible();
		await drag(files, 'left');
		await expect(preview).toBeVisible();
		const bar = (await titlebar.boundingBox())!;
		await expect.poll(async () => (await preview.boundingBox())!.y).toBe(bar.y + bar.height + 2);
		const hint = (await preview.boundingBox())!;
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
		await expect(titlebar.getByRole('tab')).toHaveCount(0);
		await expect(editor.locator('.ash-editor-local-tabs:visible')).toHaveCount(2);
		await expect(editor.locator('.ash-editor-group-header:visible')).toHaveCount(2);
		await expect.poll(async () => (await editor.boundingBox())!.width).toBe(560);
		const left = (await groups.first().boundingBox())!;
		const right = (await groups.last().boundingBox())!;
		expect(left.width).toBe(280);
		expect(right.width).toBe(left.width);
		expect(left.x).toBeLessThan(original.x);
		expect(hint.x).toBe(left.x + 2);
		expect(hint.width).toBe(left.width - 4);
		for (const group of [groups.first(), groups.last()]) {
			const tabs = (await group.locator('.ash-editor-local-tabs').boundingBox())!;
			const toolbar = group.locator('.ash-editor-group-header');
			expect((await toolbar.boundingBox())!.y).toBe(tabs.y + tabs.height);
			expect(await toolbar.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
		}
		await changes.click();
		const tree = groups.first().locator('.ash-desktop-auxiliarybar');
		await expect(tree.getByText('fixture.md')).toBeVisible();
		expect((await tree.boundingBox())!.width).toBe(left.width);
		await expect(list).toBeHidden();
		const diff = groups.last().locator('.stanza-multi-diff-editor');
		expect((await diff.boundingBox())!.width).toBe(right.width);
		const toggle = groups.last().getByRole('button', { name: 'Toggle File List', exact: true });
		await expect(toggle).toHaveAttribute('aria-pressed', 'false');
		await toggle.click();
		await expect(toggle).toHaveAttribute('aria-pressed', 'true');
		await expect(groups.last().locator('.ash-floating-details .ash-multi-diff-file-list')).toBeVisible();
		expect((await diff.boundingBox())!.width).toBe(right.width);
		await toggle.click();
		await expect(list).toBeHidden();
		await files.focus();
		await page.setViewportSize({ width: 2400, height: 800 });
		await expect(titlebar.getByRole('tab')).toHaveText(['Files', 'Changes']);
		await expect(files).toBeFocused();
		await expect(list).toBeVisible();
		await expect(editor.locator('.ash-floating-details')).toHaveCount(0);
		await expect(editor.locator('.ash-editor-group-header:visible')).toHaveCount(2);
		await page.setViewportSize({ width: 1296, height: 800 });
		await expect(editor.getByRole('tab')).toHaveText(['Files', 'Changes']);
		await expect(files).toBeFocused();
		await changes.hover();
		await editor.getByRole('button', { name: 'Close Changes', exact: true }).click();
		await expect(groups).toHaveCount(1);
		await expect(titlebar.getByRole('tab', { name: 'Files', exact: true })).toBeVisible();
		await expect.poll(async () => (await editor.boundingBox())!.width).toBe(original.width);
	});

	async function openTerminalInGroup(tab: Locator, name: string): Promise<Locator> {
		const { page } = browser;
		await tab.click();
		await page.evaluate(title => window.ashSessionsIntegration.openTerminalTab!(title), name);
		const terminal = page.getByRole('tab', { name, exact: true });
		await expect(terminal).toHaveAttribute('aria-selected', 'true');
		return terminal;
	}

	async function expectSplitRows(titlebar: Locator, editor: Locator, hosted: number, local: number) {
		const maximize = { name: 'Maximize group', exact: true };
		await expect(titlebar.locator('.ash-sessions-titlebar-side-pane button')).toHaveCount(1);
		await expect(titlebar.getByRole('tablist')).toHaveCount(hosted);
		await expect(editor.locator('.ash-editor-local-tabs:visible')).toHaveCount(local);
		await expect(titlebar.getByRole('button', maximize)).toHaveCount(hosted);
		await expect(editor.getByRole('button', maximize)).toHaveCount(local);
	}

	for (const edge of ['bottom', 'right'] as const) test(`Code hosts only the top edge when repeatedly splitting to the ${edge}`, async () => {
		const { page } = browser;
		const { titlebar, editor, changes, files, groups, drag } = await openToolTabs('windows', 4000);
		await expect(titlebar.getByRole('button', { name: 'Maximize Side Panel', exact: true })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Maximize group', exact: true })).toHaveCount(0);
		for (const count of [2, 3, 4]) {
			const tab = count === 2 ? changes : await openTerminalInGroup(files, 'Shell ' + count);
			await drag(tab, edge, groups.first());
			await page.mouse.up();
			await expect(groups).toHaveCount(count);
			const hosted = edge === 'bottom' ? 1 : count;
			await expectSplitRows(titlebar, editor, hosted, count - hosted);
		}
	});

	test('Code returns split tabs to their groups above or below the conversation', async () => {
		const { page } = browser;
		const { titlebar, editor, changes, groups, drag } = await openToolTabs('windows', 2200);
		await drag(changes, 'right');
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
		await expectSplitRows(titlebar, editor, 2, 0);
		const toggle = titlebar.getByRole('button', { name: 'Toggle Side Panel', exact: true });
		const menu = page.getByRole('menu', { name: 'Side panel', exact: true });
		for (const edge of ['top', 'left', 'bottom', 'right']) {
			await toggle.press('ArrowDown');
			await menu.getByRole('button', { name: 'Move to ' + edge, exact: true }).click();
			const hosted = edge === 'left' || edge === 'right' ? 2 : 0;
			await expectSplitRows(titlebar, editor, hosted, 2 - hosted);
		}
	});

	test('Code hosts both upper columns together and keeps a spanning lower row local', async () => {
		const { page } = browser;
		const { titlebar, editor, changes, files, groups, drag } = await openToolTabs('windows', 1296, 'draft');
		await drag(changes, 'bottom');
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
		const shell = await openTerminalInGroup(files, 'Shell');
		await drag(shell, 'right', groups.first());
		await page.mouse.up();
		await expect(groups).toHaveCount(3);
		await expectSplitRows(titlebar, editor, 0, 3);
		expect((await groups.last().boundingBox())!.width).toBe((await editor.boundingBox())!.width);
		await page.screenshot({ path: browser.info.outputPath('code-spanning-row.png') });
		await page.setViewportSize({ width: 2400, height: 800 });
		await expectSplitRows(titlebar, editor, 2, 1);
		await expect(titlebar.getByRole('tab')).toHaveText(['Files', 'Shell']);
		await expect(editor.getByRole('tab')).toHaveText('Changes');
		await page.screenshot({ path: browser.info.outputPath('code-spanning-row-wide.png') });
		const lower = await openTerminalInGroup(changes, 'Lower');
		await drag(lower, 'right', groups.last());
		await page.mouse.up();
		await expect(groups).toHaveCount(4);
		await expectSplitRows(titlebar, editor, 2, 2);
		await expect(titlebar.getByRole('tab')).toHaveText(['Files', 'Shell']);
		await page.setViewportSize({ width: 1296, height: 800 });
		await expectSplitRows(titlebar, editor, 0, 4);
	});

	test('Code hosts a spanning upper row even when the columns below cannot fit the titlebar', async () => {
		const { page } = browser;
		const { titlebar, editor, changes, groups, drag } = await openToolTabs('windows', 1296);
		await drag(changes, 'bottom');
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
		const lower = await openTerminalInGroup(changes, 'Lower');
		await drag(lower, 'right', groups.last());
		await page.mouse.up();
		await expect(groups).toHaveCount(3);
		await expectSplitRows(titlebar, editor, 1, 2);
		await expect(titlebar.getByRole('tab')).toHaveText('Files');
		await expect(editor.getByRole('tab')).toHaveText(['Changes', 'Lower']);
	});

	test('Code moves the single panel maximize button with the tab row as the window narrows and widens', async () => {
		const { page } = browser;
		const { titlebar, editor, groups } = await openToolTabs('windows', 1440, 'draft');
		const conversation = page.locator('[data-part="sessions"]');
		const hosted = titlebar.locator('.ash-sessions-titlebar-editor-region');
		const local = editor.locator('.ash-editor-local-tabs:visible');
		const maximize = { name: 'Maximize Side Panel', exact: true };
		const restore = { name: 'Restore Side Panel Size', exact: true };
		const button = page.locator('.ash-editor-header-layout:visible [data-action-id="sessions.toggleSessionPart"] button');
		await expect(groups).toHaveCount(1);
		await expect(hosted.getByRole('button', maximize)).toBeVisible();
		await expect(titlebar.locator('.ash-sessions-titlebar-side-pane button')).toHaveCount(1);
		await button.focus();
		await page.setViewportSize({ width: 1040, height: 800 });
		await expect(local.getByRole('tab', { name: /^Changes\b/u })).toBeVisible();
		await expect(local.getByRole('button', maximize)).toBeFocused();
		await expect(titlebar.getByRole('button', maximize)).toHaveCount(0);
		await button.press('ArrowDown');
		const menu = page.getByRole('menu', { name: 'Side panel', exact: true });
		await expect(menu).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(button).toBeFocused();
		await button.press('Enter');
		await expect(conversation).toBeHidden();
		await expect(hosted.getByRole('button', restore)).toBeFocused();
		await button.press('Enter');
		await expect(conversation).toBeVisible();
		await expect(local.getByRole('button', maximize)).toBeFocused();
		await page.screenshot({ path: browser.info.outputPath('code-single-local.png') });
		await page.setViewportSize({ width: 1440, height: 800 });
		await expect(hosted.getByRole('button', maximize)).toBeFocused();
		await expect(button).toHaveCount(1);
		await expect(local).toHaveCount(0);
		await page.screenshot({ path: browser.info.outputPath('code-single-hosted.png') });
	});

	test('Code reveals the existing Changes tab when Add Tab is used from the other group', async () => {
		const { page } = browser;
		const { titlebar, editor, files, changes, groups, drag } = await openToolTabs('windows', 1440, 'draft');
		await drag(changes, 'bottom');
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
		await expect(editor.getByRole('tab')).toHaveText('Changes');
		await openTerminalInGroup(changes, 'Shell');
		await files.click();
		await expect(changes).toHaveAttribute('aria-selected', 'false');
		await titlebar.getByRole('button', { name: 'Add Tab', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Changes', exact: true }).click();
		await expect(editor.getByRole('tab', { name: /^Changes\b/u })).toHaveAttribute('aria-selected', 'true');
		await expect(titlebar.getByRole('tab')).toHaveText('Files');
		await expect(changes).toHaveCount(1);
		await expect(groups).toHaveCount(2);
		await page.screenshot({ path: browser.info.outputPath('code-reuse-changes.png') });
	});

	test('Code moves Changes even when the copy modifier is held after restoring the session', async () => {
		const { page } = browser;
		const { titlebar, editor, changes, groups, drag } = await openToolTabs('windows', 1440);
		const mode = page.locator('.ash-window-mode-control');
		await mode.getByRole('button', { name: 'Ash', exact: true }).click();
		await expect(changes).toHaveCount(0);
		await mode.getByRole('button', { name: 'Code', exact: true }).click();
		await expect(titlebar.getByRole('tab')).toHaveText(['Files', 'Changes']);
		const copyKey = process.platform === 'darwin' ? 'Alt' : 'Control';
		await page.keyboard.down(copyKey);
		try {
			await drag(changes, 'bottom');
			await page.mouse.up();
		} finally {
			await page.keyboard.up(copyKey);
		}
		await expect(groups).toHaveCount(2);
		await expect(editor.getByRole('tab')).toHaveText('Changes');
		await expect(titlebar.getByRole('tab')).toHaveText('Files');
		await expect(changes).toHaveCount(1);
	});

	test('Code separates group maximize from side panel layout when stacking tabs vertically', async () => {
		const { page } = browser;
		const { titlebar, editor, changes, groups, drag } = await openToolTabs('windows', 1296, 'draft');
		const conversation = page.locator('[data-part="sessions"]');
		const maximizePanel = titlebar.getByRole('button', { name: 'Maximize Side Panel', exact: true });
		const panelActions = titlebar.getByRole('toolbar', { name: 'Side panel', exact: true }).getByRole('button');
		const toggle = titlebar.getByRole('button', { name: 'Toggle Side Panel', exact: true });
		const menu = page.getByRole('menu', { name: 'Side panel', exact: true });
		const maximizeGroup = titlebar.getByRole('button', { name: 'Maximize group', exact: true });
		await expect(maximizePanel).toBeVisible();
		await expect(maximizePanel).toHaveAttribute('aria-haspopup', 'menu');
		await expect(toggle).not.toHaveAttribute('aria-haspopup', 'menu');
		await drag(changes, 'bottom');
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
		await expect(titlebar.getByRole('tab')).toHaveText('Files');
		await expect(editor.getByRole('tab')).toHaveText('Changes');
		await expect(titlebar.locator('[data-ash-icon-id="maximize"]:visible')).toHaveCount(1);
		await expect(maximizeGroup).toBeVisible();
		await expect(maximizePanel).toHaveCount(0);
		await expect(panelActions).toHaveCount(1);
		await expect(toggle).toBeVisible();
		await expect(toggle).toHaveAttribute('aria-haspopup', 'menu');
		expect(await horizontalGap(maximizeGroup, toggle)).toBeLessThan(12);
		await page.screenshot({ path: browser.info.outputPath('code-stacked-groups.png') });

		await toggle.click();
		await expect(editor).toBeHidden();
		await toggle.click();
		await expect(groups).toHaveCount(2);
		await toggle.press('ArrowDown');
		await expect(menu).toBeVisible();
		await expect(conversation).toBeVisible();
		await menu.getByRole('menuitem', { name: 'Maximize Side Panel', exact: true }).click();
		await expect(conversation).toBeHidden();
		await expect(groups).toHaveCount(2);
		await maximizeGroup.click();
		await expect(groups).toHaveCount(1);
		await expect(titlebar.locator('[data-ash-icon-id="minimize"]:visible')).toHaveCount(1);
		await expect(panelActions).toHaveCount(1);
		await toggle.press('ArrowDown');
		await menu.getByRole('menuitem', { name: 'Restore Side Panel Size', exact: true }).click();
		await expect(conversation).toBeVisible();
		await titlebar.getByRole('button', { name: 'Restore group', exact: true }).click();
		await expect(groups).toHaveCount(2);
		await changes.hover();
		await editor.getByRole('button', { name: 'Close Changes', exact: true }).click();
		await expect(groups).toHaveCount(1);
		await expect(maximizePanel).toBeVisible();
		await expect(maximizeGroup).toHaveCount(0);
		await expect(panelActions).toHaveCount(1);
		await expect(maximizePanel).toHaveAttribute('aria-haspopup', 'menu');
		await expect(toggle).not.toHaveAttribute('aria-haspopup', 'menu');
	});

	test('Code keeps snow over the draft and maximizes each split group independently', async () => {
		const { page } = browser;
		const { editor, titlebar, files, changes, groups, drag } = await openToolTabs('windows', 1296, 'draft');
		const snow = titlebar.getByRole('button', { name: 'Turn snow off', exact: true });
		const conversation = page.locator('[data-part="sessions"]');
		await expect(snow.locator('[data-ash-icon-id="snowflake"]')).toBeVisible();
		await expect(titlebar.getByRole('tab')).toHaveCount(2);
		const gap = await horizontalGap(snow, editor);
		expect(gap).toBeGreaterThanOrEqual(0);
		expect(gap).toBeLessThan(16);
		await drag(files, 'right');
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
		const shell = await openTerminalInGroup(changes, 'Shell');
		await drag(shell, 'bottom', groups.first());
		await page.mouse.up();
		await expect(groups).toHaveCount(3);
		const rows = editor.locator('.ash-editor-local-tabs:visible');
		await expectSplitRows(titlebar, editor, 0, 3);
		await expect(rows.locator('[data-action-id="ash.sessions.hideTool"]')).toHaveCount(0);
		await expect.poll(() => horizontalGap(snow, editor)).toBe(gap);
		const layout = () => groups.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
		const original = await layout();
		await page.screenshot({ path: browser.info.outputPath('code-split-groups.png') });
		for (const tab of [files, changes, shell]) {
			const maximize = rows.filter({ has: tab }).getByRole('button', { name: 'Maximize group', exact: true });
			await expect(maximize.locator('[data-ash-icon-id="maximize"]')).toBeVisible();
			await maximize.click();
			await expect(groups).toHaveCount(1);
			await expect(tab).toBeVisible();
			await expect(conversation).toBeVisible();
			await expect.poll(() => horizontalGap(snow, editor)).toBe(gap);
			const restore = page.getByRole('button', { name: 'Restore group', exact: true });
			await expect(restore.locator('[data-ash-icon-id="minimize"]')).toBeVisible();
			await restore.press('Enter');
			await expect.poll(layout).toEqual(original);
			await expect.poll(() => horizontalGap(snow, editor)).toBe(gap);
		}
		await page.setViewportSize({ width: 2400, height: 800 });
		await expectSplitRows(titlebar, editor, 2, 1);
		await expect.poll(() => horizontalGap(snow, editor)).toBe(gap);
	});

	test('Code splits Changes to the right and keeps legible tabs above the toolbars when native controls fit', async () => {
		const { page } = browser;
		const { editor, titlebar, changes, groups, preview, drag } = await openToolTabs('mac', 1176);
		await expect(titlebar.getByRole('tab')).toHaveText(['Files', 'Changes']);
		await drag(changes, 'right');
		await expect(preview).toBeVisible();
		await expect.poll(async () => (await preview.boundingBox())!.y).toBe(2);
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
		const slots = titlebar.locator('.ash-sessions-titlebar-editor-slot');
		await expect(slots).toHaveCount(2);
		await expect(slots.getByRole('tab')).toHaveText(['Files', 'Changes']);
		for (const index of [0, 1]) {
			const slot = slots.nth(index);
			const group = (await groups.nth(index).boundingBox())!;
			expect((await slot.boundingBox())!.x).toBe(group.x);
			const label = slot.getByRole('tab').locator('.ash-icon-label-text');
			await expect.poll(() => label.evaluate(node => node.clientWidth > 0 && node.scrollWidth <= node.clientWidth)).toBe(true);
			await expectTitleClearOfClose(slot.locator('.ash-tab'));
			expect(await slot.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
		}
		await setWindowControls('windows');
		await expect(editor.getByRole('tab')).toHaveText(['Files', 'Changes']);
		await setWindowControls('windows', 0);
		await expect(slots.getByRole('tab')).toHaveText(['Files', 'Changes']);
	});

	test('Code budgets the first split action and its inset in the preview at the titlebar boundary', async () => {
		const { page } = browser;
		const { editor, titlebar, changes, groups, preview, drag } = await openToolTabs('windows', 1296);
		// At this caption inset two minimum-width columns fit exactly. A single
		// extra pixel must move the preview and both strips below the titlebar.
		const inset = 30;
		await setWindowControls('windows', inset);
		await expect(titlebar.getByRole('tab')).toHaveText(['Files', 'Changes']);
		await expect(titlebar.locator('.ash-editor-header-layout:visible')).toHaveCount(1);
		await drag(changes, 'right');
		await expect(preview).toBeVisible();
		expect((await preview.boundingBox())!.y).toBe((await titlebar.boundingBox())!.y + 2);
		await page.keyboard.press('Escape');
		await page.mouse.up();
		await expect(groups).toHaveCount(1);
		await setWindowControls('windows', inset + 1);
		const top = (await groups.boundingBox())!.y;
		await drag(changes, 'right');
		await expect(preview).toBeVisible();
		const hint = (await preview.boundingBox())!;
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
		await expect(editor.locator('.ash-editor-local-tabs:visible')).toHaveCount(2);
		expect(hint.y).toBe(top + 2);
		expect(hint.y).toBe((await groups.last().boundingBox())!.y + 2);
		await setWindowControls('windows', inset);
		await expect(titlebar.getByRole('tab')).toHaveText(['Files', 'Changes']);
		await expect(titlebar.locator('.ash-editor-header-layout:visible')).toHaveCount(2);
	});

	test('Code budgets terminal actions only in the column that will keep the terminal', async () => {
		const { page } = browser;
		const { titlebar, groups, changes, drag, preview } = await openToolTabs('windows', 1880);
		await changes.hover();
		await titlebar.getByRole('button', { name: 'Close Changes', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.openTerminalTab!('Split terminal'));
		const terminal = page.getByRole('tab', { name: /Split terminal/u });
		await expect(terminal).toHaveAttribute('aria-selected', 'true');
		await expect(titlebar.locator('.ash-editor-title-actions')).toBeVisible();
		// The right column fits Files but has no room for a terminal menu.
		await drag(terminal, 'right');
		await expect(preview).toBeVisible();
		expect((await preview.boundingBox())!.y).toBe((await groups.boundingBox())!.y + 2);
		const group = (await groups.boundingBox())!;
		await page.mouse.move(group.x + group.width * 0.07, group.y + group.height / 2, { steps: 12 });
		await expect(preview).toBeVisible();
		const hint = (await preview.boundingBox())!;
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
		const slots = titlebar.locator('.ash-sessions-titlebar-editor-slot');
		await expect(slots).toHaveCount(2);
		await expect(slots.first().locator('.ash-editor-title-actions')).toBeVisible();
		await expect(slots.last().getByRole('tab', { name: 'Files', exact: true })).toBeVisible();
		expect(hint.y).toBe((await titlebar.boundingBox())!.y + 2);
	});

	test('Code previews a hosted row when a split separates pinned and ordinary tabs', async () => {
		const { page } = browser;
		const { editor, titlebar, groups, files, changes, drag, preview } = await openToolTabs('mac', 1296);
		await files.press('Alt+Enter');
		await expect(editor.locator('.ash-sticky-editor-tabs-row').getByRole('tab')).toHaveText('Files');
		await expect(editor.locator('.ash-ordinary-editor-tabs-row').getByRole('tab')).toHaveText('Changes');
		await expect(titlebar.getByRole('tab')).toHaveCount(0);
		await drag(changes, 'right');
		await expect(preview).toBeVisible();
		const hint = (await preview.boundingBox())!;
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
		await expect(titlebar.getByRole('tab')).toHaveText(['Files', 'Changes']);
		await expect(titlebar.locator('.ash-sticky-editor-tabs-row').getByRole('tab')).toHaveText('Files');
		expect(hint.y).toBe((await titlebar.boundingBox())!.y + 2);
	});

	test('Code previews the actual Grid bounds when a vertical split is split horizontally again', async () => {
		const { page } = browser;
		const { titlebar, editor, files, changes, groups, preview, drag } = await openToolTabs('windows', 2256);
		await drag(files, 'left');
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
		await expect(titlebar.getByRole('tab')).toHaveText(['Files', 'Changes']);

		const split = async (name: string, edge: 'bottom' | 'right', count: number) => {
			const tab = await openTerminalInGroup(changes, name);
			await drag(tab, edge, groups.nth(1));
			await expect(preview).toBeVisible();
			const hint = (await preview.boundingBox())!;
			await page.mouse.up();
			await expect(groups).toHaveCount(count);
			// A 2px inset leaves the receiving group's border visible.
			await expect.poll(async () => groups.filter({ has: tab }).boundingBox()).toEqual({
				x: hint.x - 2, y: hint.y - 2, width: hint.width + 4, height: hint.height + 4,
			});
		};
		await split('Lower terminal', 'bottom', 3);
		await split('Upper terminal', 'right', 4);
		await expect(titlebar.getByRole('tab')).toHaveCount(0);
		const lower = (await groups.last().boundingBox())!;
		const upper = (await groups.nth(2).boundingBox())!;
		expect(lower.width).toBeGreaterThan(upper.width);
		expect(lower.y).toBe(upper.y + upper.height);
		await page.setViewportSize({ width: 4000, height: 800 });
		await expectSplitRows(titlebar, editor, 3, 1);
		await expect(titlebar.getByRole('tab')).toHaveText(['Files', 'Changes', 'Upper terminal']);
		await expect(editor.getByRole('tab')).toHaveText('Lower terminal');
	});

	test('Code previews a whole column move and a copy using the retained sash sizes', async () => {
		const { page } = browser;
		const { files, changes, groups, drag, preview, titlebar } = await openToolTabs('windows', 2256);
		await drag(files, 'left');
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
		await expect(titlebar.getByRole('tab')).toHaveText(['Files', 'Changes']);
		const first = (await groups.first().boundingBox())!;
		const x = first.x + first.width;
		const y = first.y + first.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x + 100, y, { steps: 12 });
		await page.mouse.up();
		await expect.poll(async () => (await groups.first().boundingBox())!.width).toBe(first.width + 100);
		const original = await groups.last().evaluateHandle(node => node);
		await drag(changes, 'left', groups.first());
		await expect(preview).toBeVisible();
		const move = (await preview.boundingBox())!;
		expect(move.width).toBe(first.width - 100 - 4);
		await page.mouse.up();
		await expect(titlebar.getByRole('tab')).toHaveText(['Changes', 'Files']);
		expect(await groups.first().evaluate((node, source) => node === source, original)).toBe(true);
		await original.dispose();
		expect((await groups.first().boundingBox())!.width).toBe(move.width + 4);

		const copyKey = process.platform === 'darwin' ? 'Alt' : 'Control';
		await page.keyboard.down(copyKey);
		try {
			await drag(files, 'right', groups.last());
			await expect(preview).toBeVisible();
			const copy = (await preview.boundingBox())!;
			await page.mouse.up();
			await expect(groups).toHaveCount(3);
			await expect(files).toHaveCount(2);
			await expect(changes).toHaveCount(1);
			await expect.poll(async () => (await groups.last().boundingBox())!.width).toBe(copy.width + 4);
			expect((await groups.first().boundingBox())!.width).toBe(move.width + 4);
		} finally {
			await page.keyboard.up(copyKey);
		}
	});

	test('Code does not offer an extra column that would displace the conversation', async () => {
		const { page } = browser;
		const { changes, groups, preview, drag } = await openToolTabs('windows', 1140);
		await drag(changes, 'right');
		await expect(page.locator('.ash-tab.ash-dnd-dragging')).toBeVisible();
		await expect(preview).toHaveCount(0);
		await page.mouse.up();
		await expect(groups).toHaveCount(1);
		await expect(page.locator('[data-part="sessions"]')).toBeVisible();
		await page.setViewportSize({ width: 1296, height: 800 });
		await expect(page.getByRole('tab', { name: 'Files', exact: true })).toBeVisible();
		await drag(changes, 'right');
		await expect(preview).toBeVisible();
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
	});

	test('Code keeps the inner sash position across tab and file tree breakpoints and a narrow window', async () => {
		const { page } = browser;
		const { editor, titlebar, files, changes, groups, drag } = await openToolTabs('windows', 2112);
		await drag(files, 'left');
		await page.mouse.up();
		await expect(groups).toHaveCount(2);
		await expect(titlebar.locator('.ash-sessions-titlebar-editor-slot')).toHaveCount(2);
		const widths = () => groups.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
		const initial = await widths();
		const left = (await groups.first().boundingBox())!;
		const x = left.x + left.width;
		const y = left.y + left.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		try {
			await page.mouse.move(x + 100, y, { steps: 12 });
			await expect(editor.locator('.ash-empty-file-editor')).toBeVisible();
			await expect(editor.getByRole('tab')).toHaveText(['Files', 'Changes']);
			await expect.poll(widths).toEqual([initial[0]! + 100, initial[1]! - 100]);
		} finally {
			await page.mouse.up();
		}
		const resized = await widths();
		const diff = editor.locator('.ash-session-changes-editor');
		const originalDiff = await diff.evaluateHandle(node => node);
		await changes.focus();
		await page.setViewportSize({ width: 400, height: 800 });
		await expect.poll(widths).toEqual([400, 400]);
		expect((await groups.last().boundingBox())!.y).toBeGreaterThan((await groups.first().boundingBox())!.y);
		await expect(changes).toBeFocused();
		await page.setViewportSize({ width: 2112, height: 800 });
		await expect.poll(widths).toEqual(resized);
		await expect(changes).toBeFocused();
		expect(await diff.evaluate((node, original) => node === original, originalDiff)).toBe(true);
		await originalDiff.dispose();
	});

	test('Code keeps the active tab visible and lets the overflow menu switch or close hidden tabs', async () => {
		const { page, mode, toggle, editor, dragSplit } = await openSidePaneFixture();
		await mode.getByRole('button', { name: 'Code', exact: true }).click();
		await toggle.click();
		await editor.locator('.ash-empty-editor-group-add-tab:visible').getByRole('button', { name: 'Files', exact: true }).click();
		const strip = page.locator('.ash-editor-tab-strip:visible');
		const tabs = strip.getByRole('tab');
		const add = strip.getByRole('button', { name: 'Add Tab', exact: true });
		const more = strip.getByRole('button', { name: 'More Tabs', exact: true });
		await add.click();
		await page.getByRole('menuitem', { name: 'Changes', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.openTerminalTab!('Terminal'));
		await expect(tabs).toHaveText(['Files', 'Changes', 'Terminal']);
		await expect(more).toBeHidden();
		const overflowAction = strip.locator('[role="tablist"] > .ash-overflow-action:last-child');
		await expect(overflowAction).toHaveCount(0);
		const scrollbars = strip.locator('.ash-scrollable-element, .ash-scrollbar-viewport, .ash-scrollbar-track-horizontal');
		await expect(scrollbars).toHaveCount(0);

		await dragSplit(0.3);
		await expect(tabs).toHaveText(['Terminal']);
		await expect(tabs).toHaveAttribute('aria-selected', 'true');
		await expect(overflowAction.getByRole('button', { name: 'More Tabs', exact: true })).toBeVisible();
		await tabs.press('ArrowRight');
		await expect(more).toBeFocused();
		await expect(more).toHaveAttribute('tabindex', '0');
		await more.press('ArrowLeft');
		await expect(tabs).toBeFocused();
		await expect(tabs).toHaveAttribute('tabindex', '0');
		await expect(more.locator('[data-ash-icon-id="chevron-down-large"]:visible')).toHaveCount(1);
		await expectCenteredTitlebarIcon(more, 32);
		await expect(add).toBeInViewport({ ratio: 1 });
		const lastTab = strip.locator('.ash-tab:visible').last();
		const gap = await strip.getByRole('tablist').evaluate(element => parseFloat(getComputedStyle(element).columnGap));
		expect(await horizontalGap(lastTab, more)).toBe(gap);
		const actionGap = await strip.evaluate(element => parseFloat(getComputedStyle(element).getPropertyValue('--ash-actionBar-gap')));
		expect(await horizontalGap(more, add)).toBe(actionGap);
		await tabs.press('End');
		await expect(more).toBeFocused();
		await page.keyboard.press('Enter');
		const menu = page.getByRole('menu');
		await expect(menu).toHaveClass(/ash-menu-indicators-trailing/);
		await expect(menu.getByRole('menuitem')).toHaveText(['Files', 'Changes']);
		await expect(menu.getByRole('menuitem', { name: 'Files' })).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(menu.getByRole('button', { name: 'Close Files' })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(more).toBeFocused();
		await more.click();
		await menu.getByRole('menuitem', { name: 'Changes' }).click();
		// Moving the terminal actions off the strip makes room for a second fit tab.
		await expect(tabs).toHaveText(['Files', 'Changes']);
		await dragSplit(0.28);
		await expect(tabs).toHaveText(['Changes']);
		await expect(tabs).toHaveAttribute('aria-selected', 'true');
		await more.click();
		await expect(menu.getByRole('menuitem')).toHaveText(['Files', 'Terminal']);
		await expect(strip.getByRole('button', { name: 'Close Changes' })).toBeVisible();
		await expect(menu.getByRole('menuitem', { name: 'Terminal' }).locator('[data-ash-icon-id="terminal"]')).toBeVisible();
		await expect(menu.locator('.ash-menu-row-actions').first()).toHaveCSS('opacity', '1');
		await expect(scrollbars).toHaveCount(0);
		await expect(page.locator('.ash-sessions-titlebar-editor-region')).toHaveCSS('overflow-x', 'clip');
		for (const theme of ['ash-dark', 'ash-high-contrast-light', 'ash-high-contrast-dark', 'ash-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await expect(menu.getByRole('button', { name: 'Close Files' })).toBeInViewport({ ratio: 1 });
			await page.screenshot({ path: browser.info.outputPath(theme + '-tab-overflow.png') });
		}
		await menu.getByRole('button', { name: 'Close Files' }).click();
		await expect(menu).toBeHidden();
		await expect(strip.getByRole('tab', { name: 'Changes' })).toHaveAttribute('aria-selected', 'true');
		await dragSplit(0.55);
		await expect(tabs).toHaveText(['Changes', 'Terminal']);
		await expect(more).toBeHidden();
		await expect(overflowAction).toHaveCount(0);
		expect(await horizontalGap(lastTab, add)).toBe(gap);
	});

	test('Adjacent titlebar actions use the action bar gap across toolbars', async () => {
		const { page, mode, toggle, trigger } = await openSidePaneFixture();
		await mode.getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		const titlebar = page.locator('[data-part="titlebar"]');
		const navigation = titlebar.getByRole('toolbar', { name: 'Title bar left actions' });
		const back = navigation.getByRole('button', { name: 'Back' });
		const forward = navigation.getByRole('button', { name: 'Forward' });
		const actions = titlebar.getByRole('toolbar', { name: 'Session actions' });
		const info = actions.getByRole('button', { name: 'Toggle session information' });
		await expect(info).toBeVisible();
		await expect(actions.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
		await expect(toggle).toHaveAttribute('aria-pressed', 'false');

		const expectGaps = async (expected: number) => {
			expect(await horizontalGap(back, forward)).toBe(expected);
			expect(await horizontalGap(info, toggle)).toBe(expected);
		};
		await expectGaps(await titlebar.evaluate(element => parseFloat(getComputedStyle(element).getPropertyValue('--ash-actionBar-gap'))));
		await titlebar.evaluate(element => element.style.setProperty('--ash-actionBar-gap', '6px'));
		await expectGaps(6);

		await toggle.click();
		await trigger.press('ArrowDown');
		await page.getByRole('menu', { name: 'Side panel' }).getByRole('button', { name: 'Move to left' }).click();
		await expect(titlebar).toHaveClass(/editor-leading/);
		await expect(titlebar.locator('.ash-sessions-titlebar-editor-region').getByRole('button', { name: 'Maximize Side Panel', exact: true })).toBeVisible();
		expect(await horizontalGap(trigger, info)).toBeGreaterThan(6);
		await expectGaps(6);
	});

	test('Opening the empty Code side panel leaves Files unfocused and its tooltip hidden', async () => {
		const { page, mode, toggle, editor } = await openSidePaneFixture();
		await mode.getByRole('button', { name: 'Code', exact: true }).click();
		await page.clock.install();
		await toggle.click();
		const files = editor.locator('.ash-empty-editor-group-add-tab:visible').getByRole('button', { name: 'Files', exact: true });
		await expect(files).toBeVisible();
		await page.clock.runFor(1000);
		await expect(files).not.toBeFocused();
		await expect(page.getByRole('tooltip').filter({ hasText: 'Files' })).toHaveCount(0);
	});

	test('Side panel layout clicks keep the menu closed until the pointer leaves and re-enters', async () => {
		const { page, toggle, trigger } = await openSidePaneFixture();
		const chat = page.locator('[data-part="sessions"]');
		const menu = page.getByRole('menu', { name: 'Side panel' });
		await toggle.click();
		await page.clock.install();
		for (const expanded of [true, false]) {
			await trigger.click();
			await expect(chat).toBeVisible({ visible: !expanded });
			await page.clock.runFor(500);
			await expect(menu).toBeHidden();
		}
		await page.mouse.move(40, 400);
		await trigger.hover();
		await expect(menu).toBeVisible();
		await trigger.click();
		await expect(chat).toBeHidden();
		await page.clock.runFor(500);
		await expect(menu).toBeHidden();
		await trigger.press('ArrowDown');
		await expect(menu.getByRole('menuitem', { name: 'Collapse' })).toBeVisible();
	});

	test('Side panel layout keeps the menu open while hovering its toolbar and honors the hover delay', async () => {
		const { page, toggle, trigger, editor } = await openSidePaneFixture();
		const menu = page.getByRole('menu', { name: 'Side panel' });
		await page.clock.install();
		await page.clock.pauseAt(new Date());
		await toggle.click();
		await page.mouse.move(40, 400);
		await toggle.hover();
		await page.clock.runFor(350);
		const bounds = (await toggle.boundingBox())!;
		await page.mouse.move(bounds.x + 5, bounds.y + bounds.height / 2);
		await page.clock.runFor(499);
		await expect(page.getByRole('tooltip')).toHaveCount(0);
		await page.clock.runFor(1);
		await expect(page.getByRole('tooltip')).toBeVisible();
		await page.mouse.move(40, 400);
		await page.clock.runFor(500);
		await trigger.hover();
		await page.clock.runFor(200);
		await expect(menu).toBeHidden();
		const anchor = (await trigger.boundingBox())!;
		await page.mouse.move(anchor.x + 4, anchor.y + anchor.height / 2);
		await page.clock.runFor(299);
		await expect(menu).toBeHidden();
		await page.clock.runFor(1);
		await expect(menu).toBeVisible();
		const popup = (await menu.boundingBox())!;
		const gap = popup.y - anchor.y - anchor.height;
		expect(gap).toBeGreaterThan(0);
		// Move toward the far end of the toolbar, outside the trigger's horizontal span.
		for (const step of [0.1, 0.4, 0.7]) {
			await page.mouse.move(anchor.x - 50 * step, popup.y - gap * (1 - step));
			await page.clock.runFor(40);
		}
		await expect(menu).toBeVisible();
		const left = menu.getByRole('button', { name: 'Move to left' });
		const button = (await left.boundingBox())!;
		await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
		await page.clock.resume();
		await page.clock.runFor(1000);
		await expect(menu).toBeVisible();
		await expect(page.getByRole('tooltip', { name: 'Move to left' })).toBeVisible();
		await page.screenshot({ path: browser.info.outputPath('side-pane-layout-hover.png') });
		await menu.getByRole('menuitem', { name: 'Expand' }).hover();
		await page.clock.runFor(1000);
		await expect(menu).toBeVisible();
		await expect(page.getByRole('tooltip')).toHaveCount(0);
		await page.mouse.move(40, 400);
		await expect(menu).toBeHidden();
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.hover.delay', 1200));
		await trigger.hover();
		await page.clock.runFor(500);
		await expect(menu).toBeHidden();
		await page.clock.runFor(750);
		await expect(menu).toBeVisible();
		await left.hover();
		await page.clock.runFor(1300);
		await expect(page.getByRole('tooltip', { name: 'Move to left' })).toBeVisible();
		await left.click();
		await expect(menu).toBeHidden();
		await expect(page.getByRole('tooltip')).toHaveCount(0);
		expect((await editor.boundingBox())!.x).toBeLessThan((await page.locator('[data-part="sessions"]').boundingBox())!.x);
	});

	test('Side panel layout hover moves the live pane, retains both splits and preserves the direct toggle', async () => {
		const { page, toggle, trigger, editor, dragSplit, expectSplit } = await openSidePaneFixture();
		const chat = page.locator('[data-part="sessions"]');
		const menu = page.getByRole('menu', { name: 'Side panel' });
		const positions = menu.getByRole('toolbar', { name: 'Move to' });
		const edge = (name: string) => positions.getByRole('button', { name: 'Move to ' + name });
		await toggle.click();
		await dragSplit(0.4);
		await toggle.focus();
		await trigger.hover();
		await expect(edge('right')).toHaveAttribute('aria-pressed', 'true');
		await expect(toggle).toBeFocused();
		await expect(menu.getByRole('menuitem', { name: 'Move to new window' })).toHaveCount(0);
		await page.mouse.move(40, 400);
		await expect(menu).toBeHidden();
		await trigger.press('ArrowDown');
		await expect(edge('right')).toBeFocused();
		await page.keyboard.press('ArrowLeft');
		await expect(edge('left')).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(menu).toBeHidden();
		await expectSplit(0.4);
		expect((await editor.boundingBox())!.x).toBeLessThan((await chat.boundingBox())!.x);
		await expect.poll(async () => (await page.locator('.ash-sessions-titlebar-session-content').boundingBox())!.x)
			.toBeCloseTo((await chat.boundingBox())!.x, 0);
		await trigger.hover();
		await edge('top').click();
		await expect.poll(async () => (await editor.boundingBox())!.width).toBe((await chat.boundingBox())!.width);
		const upper = (await editor.boundingBox())!;
		expect(upper.y + upper.height).toBe((await chat.boundingBox())!.y);
		await page.mouse.move(upper.x + 80, upper.y + upper.height);
		await page.mouse.down();
		await page.mouse.move(upper.x + 80, upper.y + upper.height - 70, { steps: 5 });
		await page.mouse.up();
		const resized = (await editor.boundingBox())!.height;
		expect(resized).toBeCloseTo(upper.height - 70, 0);
		await trigger.click({ button: 'right' });
		await edge('bottom').click();
		await expect.poll(async () => (await editor.boundingBox())!.y).toBe((await chat.boundingBox())!.height);
		expect((await editor.boundingBox())!.height).toBeCloseTo(resized - (await page.locator('[data-part="titlebar"]').boundingBox())!.height, 0);
		await trigger.hover();
		await menu.getByRole('menuitem', { name: 'Expand' }).click();
		await expect(chat).toBeHidden();
		await trigger.hover();
		await expect(menu.getByRole('menuitem', { name: 'Collapse' })).toBeVisible();
		await expect(positions.getByRole('button', { pressed: true })).toHaveCount(0);
		await edge('bottom').click();
		await expect(chat).toBeVisible();
		await trigger.click();
		await expect(chat).toBeHidden();
		await trigger.press('ControlOrMeta+Shift+Backslash');
		await expect(chat).toBeVisible();
		await toggle.click();
		await page.evaluate(() => window.ashSessionsIntegration.remountAfterDirectDispose());
		await toggle.click();
		await trigger.press('ArrowDown');
		await expect(edge('bottom')).toHaveAttribute('aria-pressed', 'true');
		expect((await editor.boundingBox())!.height).toBeCloseTo(resized - (await page.locator('[data-part="titlebar"]').boundingBox())!.height, 0);
		await edge('right').click();
		await expectSplit(0.4);
		expect((await editor.boundingBox())!.x).toBeGreaterThan((await chat.boundingBox())!.x);
	});

	test('Side panel layout moves Changes to a new window and returns the tab to Code', async () => {
		const { page, mode, toggle, editor } = await openSidePaneFixture();
		await mode.getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await toggle.click();
		await editor.locator('.ash-empty-editor-group-add-tab:visible').getByRole('button', { name: 'Changes', exact: true }).click();
		await expect(editor.locator('.ash-session-changes-editor')).toBeVisible();
		const trigger = page.getByRole('button', { name: 'Maximize Side Panel', exact: true });
		await trigger.hover();
		const menu = page.getByRole('menu', { name: 'Side panel' });
		const move = menu.getByRole('menuitem', { name: 'Move to new window' });
		await expect(move).toBeVisible();
		await expect(menu.locator('.ash-menu-keybinding')).toBeVisible();
		const buttons = menu.getByRole('toolbar', { name: 'Move to' }).getByRole('button');
		await expect(buttons).toHaveCount(4);
		for (const button of await buttons.all()) await expectCenteredTitlebarIcon(button);
		const bounds = (await menu.boundingBox())!;
		const anchor = (await trigger.boundingBox())!;
		expect(Math.abs(bounds.x + bounds.width - anchor.x - anchor.width)).toBeLessThanOrEqual(2);
		expect(bounds.y).toBeGreaterThan(anchor.y + anchor.height);
		await page.screenshot({ path: browser.info.outputPath('side-pane-layout.png') });
		const [popup] = await Promise.all([page.waitForEvent('popup'), move.click()]);
		await expect(popup.locator('.ash-session-changes-editor')).toBeVisible();
		await expect.poll(async () => (await popup.locator('.ash-session-changes-editor').boundingBox())!.width)
			.toBeGreaterThan((await popup.evaluate(() => innerWidth)) * 0.9);
		await expect(editor).toBeHidden();
		await expect(page.locator('[data-part="sessions"]')).toBeVisible();
		await popup.getByRole('button', { name: 'Return to main window', exact: true }).click();
		await expect(editor.locator('.ash-session-changes-editor')).toBeVisible();
		await expect.poll(() => popup.isClosed()).toBe(true);
	});

	test('Side panel layout stays reachable with a narrow titlebar and keyboard focus in Chinese', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 720, height: 660 });
		await page.goto('/sessions.html?multiHost&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.getByRole('button', { name: '切换侧面板', exact: true }).click();
		const trigger = page.getByRole('button', { name: '最大化侧面板', exact: true });
		const menu = page.getByRole('menu', { name: '侧面板' });
		for (const theme of ['ash-dark', 'ash-high-contrast-dark']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await trigger.press('ArrowDown');
			await expect(menu.getByRole('button', { name: '移到右侧' })).toBeFocused();
			await page.keyboard.press('ArrowDown');
			await expect(menu.getByRole('menuitem', { name: '展开' })).toBeFocused();
			await expect(menu).toBeInViewport({ ratio: 1 });
			await page.screenshot({ path: browser.info.outputPath(theme + '-layout.png') });
			await page.keyboard.press('Escape');
			await expect(trigger).toBeFocused();
			await expect(menu).toBeHidden();
		}
	});

	test('Chat and Code share the window split across tools, resizing and reload', async () => {
		const { page, mode, toggle, editor, expectSplit, dragSplit } = await openSidePaneFixture();
		await toggle.click();
		await expectSplit(0.5);
		await dragSplit(0.4);
		await page.locator('.ash-primary-sidebar-sash').press('ArrowRight');
		await expectSplit(0.4);

		await toggle.click();
		await expect(editor).toBeHidden();
		await page.setViewportSize({ width: 1680, height: 900 });
		await toggle.click();
		await expectSplit(0.4);
		await page.setViewportSize({ width: 900, height: 900 });
		await expect.poll(async () => (await editor.boundingBox())?.width).toBe(300);
		await page.setViewportSize({ width: 1440, height: 900 });
		await expectSplit(0.4);

		await mode.getByRole('button', { name: 'Code', exact: true }).click();
		await expect(editor).toBeHidden();
		await page.evaluate(() => window.ashSessionsIntegration.openTerminalTab!('Shell'));
		await expect(page.getByRole('tab', { name: 'Shell', exact: true })).toBeVisible();
		await expectSplit(0.4);
		await dragSplit(0.55);
		await mode.getByRole('button', { name: 'Ash', exact: true }).click();
		await expect(editor.locator('.ash-empty-editor-group-add-tab:visible')).toBeVisible();
		await expectSplit(0.55);

		await toggle.click();
		await expect(editor).toBeHidden();
		await page.evaluate(() => window.ashSessionsIntegration.remountAfterDirectDispose());
		await page.setViewportSize({ width: 1560, height: 900 });
		await toggle.click();
		await expectSplit(0.55);
	});

	test('double-clicking the sidebar divider restores its default width in Chat and Code', async () => {
		const { page, mode, toggle, editor, expectSplit, dragSplit } = await openSidePaneFixture();
		const sidebar = page.locator('[data-part="sidebar"]');
		const sash = page.locator('.ash-primary-sidebar-sash');
		const width = async () => (await sidebar.boundingBox())!.width;
		const initialWidth = await width();
		expect(initialWidth).toBe(defaultSidebarWidth);
		const resetSidebar = async () => {
			await sash.press('ArrowRight');
			await expect.poll(width).toBeGreaterThan(initialWidth);
			await sash.dblclick();
			await expect.poll(width).toBe(initialWidth);
		};

		await toggle.click();
		await expectSplit(0.5);
		await dragSplit(0.4);
		await resetSidebar();
		await expectSplit(0.4);
		await page.setViewportSize({ width: 1560, height: 900 });
		await expect.poll(width).toBe(initialWidth);
		await expectSplit(0.4);

		await mode.getByRole('button', { name: 'Code', exact: true }).click();
		await expect(editor).toBeHidden();
		await expect.poll(width).toBe(initialWidth);
		await resetSidebar();
		await page.evaluate(() => window.ashSessionsIntegration.remountAfterDirectDispose());
		await expect.poll(width).toBe(initialWidth);
	});

	test('double-clicking the conversation divider restores an equal split in Chat and Code', async () => {
		const { page, mode, toggle, editor, expectSplit, dragSplit, resetSplit } = await openSidePaneFixture();
		await toggle.click();
		await expectSplit(0.5);
		await dragSplit(0.4);
		await page.locator('.ash-primary-sidebar-sash').dblclick();
		await expectSplit(0.4);
		await page.getByRole('button', { name: 'Maximize Side Panel', exact: true }).click();
		await page.getByRole('button', { name: 'Restore Side Panel Size', exact: true }).click();
		await expectSplit(0.4);
		await resetSplit();
		await expectSplit(0.5);
		await expect(page.locator('[data-part="sidebar"]')).toHaveCSS('width', `${defaultSidebarWidth}px`);

		await mode.getByRole('button', { name: 'Code', exact: true }).click();
		await expect(editor).toBeHidden();
		await toggle.click();
		await expectSplit(0.5);
		await dragSplit(0.6);
		await resetSplit();
		await expectSplit(0.5);
		await expect(page.locator('[data-part="sidebar"]')).toHaveCSS('width', `${defaultSidebarWidth}px`);
		await dragSplit(0.4);
		// Keep the sidebar and constrain both panes to their 300px minimum.
		await page.setViewportSize({ width: defaultSidebarWidth + 600, height: 900 });
		await expect(page.locator('[data-part="sidebar"]')).toBeVisible();
		await expect(page.locator('[data-part="sessions"]')).toHaveCSS('width', '300px');
		await expect(editor).toHaveCSS('width', '300px');
		// Widening reveals whether the reset replaced the saved 40% split.
		await resetSplit();
		await page.setViewportSize({ width: 1440, height: 900 });
		await expectSplit(0.5);
		await toggle.click();
		await expect(editor).toBeHidden();
		await page.evaluate(() => window.ashSessionsIntegration.remountAfterDirectDispose());
		await toggle.click();
		await expectSplit(0.5);
	});

	test('Chat and Code keep independent side panels with toggles at the trailing edge', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const mode = page.locator('.ash-window-mode-control');
		const titlebar = page.locator('[data-part="titlebar"]');
		const panel = titlebar.getByRole('toolbar', { name: '侧面板', exact: true });
		const toggle = panel.getByRole('button', { name: '切换侧面板', exact: true });
		const maximize = titlebar.getByRole('button', { name: '最大化侧面板', exact: true });
		const restore = titlebar.getByRole('button', { name: '还原侧面板大小', exact: true });
		const conversation = page.locator('[data-part="sessions"]');
		const editor = page.locator('[data-part="editor"]');
		const editorRegion = titlebar.locator('.ash-sessions-titlebar-editor-region');
		const emptyActions = editor.locator('.ash-empty-editor-group-add-tab:visible');
		const searchSessionFiles = { name: '搜索会话文件', exact: true };
		const connectWord = { name: '连接本地 Word 文档…', exact: true };
		const searchFilesCard = emptyActions.getByRole('button', searchSessionFiles);
		const searchFilesMenuItem = page.getByRole('menuitem', searchSessionFiles);
		const addTab = page.locator('.ash-editor-tab-strip:visible').getByRole('button', { name: '添加标签页', exact: true });
		const expectEmptyGroup = async (): Promise<void> => {
			await expect(emptyActions.getByRole('button', { name: '文件', exact: true })).toBeVisible();
			await expect(page.locator('.ash-editor-tab-strip:visible').getByRole('tab')).toHaveCount(0);
			await expect(addTab).toBeVisible();
		};
		await expectCenteredTitlebarIcon(toggle);
		await expect(toggle).toHaveCSS('border-radius', '8px');
		const chatBounds = (await toggle.boundingBox())!;
		const windowBar = (await titlebar.boundingBox())!;
		expect(windowBar.x + windowBar.width - chatBounds.x - chatBounds.width).toBe(6);
		await expect(editor).toBeHidden();
		await expect(maximize).toHaveCount(0);
		await toggle.press('Enter');
		await expect(editor).toBeVisible();
		await expectEmptyGroup();
		await expect(emptyActions.getByRole('button', { name: '新建文档', exact: true })).toBeVisible();
		await expect(emptyActions.getByRole('button', connectWord)).toHaveCount(0);
		await page.screenshot({ path: browser.info.outputPath('chat-empty-side-panel.png') });
		await searchFilesCard.press('Enter');
		const filePicker = page.getByRole('combobox', { name: '搜索文件', exact: true });
		await expect(filePicker).toBeFocused();
		await filePicker.press('Escape');
		await expect(searchFilesCard).toBeFocused();
		await expect(editor.getByRole('button', { name: '新建文件', exact: true })).toHaveCount(0);
		await expect(editor.getByRole('button', { name: '变更', exact: true })).toHaveCount(0);
		await expect(emptyActions.getByRole('button', { name: 'iOS 模拟器', exact: true })).toHaveCount(0);
		await expect(emptyActions.getByRole('button', { name: '通讯录', exact: true })).toHaveCount(0);
		await addTab.press('Enter');
		await expect(page.getByRole('menuitem', { name: '文件', exact: true })).toBeVisible();
		await expect(searchFilesMenuItem).toBeVisible();
		await expect(page.getByRole('menuitem', { name: '新建文档', exact: true })).toBeVisible();
		await expect(page.getByRole('menuitem', connectWord)).toHaveCount(0);
		await expect(page.getByRole('menuitem', { name: '新建文件', exact: true })).toHaveCount(0);
		await expect(page.getByRole('menuitem', { name: 'iOS 模拟器', exact: true })).toHaveCount(0);
		await expect(page.getByRole('menuitem', { name: '通讯录', exact: true })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(addTab).toBeFocused();
		await expect(toggle).toHaveAttribute('aria-pressed', 'true');
		await page.mouse.move(16, 180);
		await expect(toggle).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect.poll(() => toggle.boundingBox()).toEqual(chatBounds);
		await expectCenteredTitlebarIcon(maximize);
		const maxBounds = (await maximize.boundingBox())!;
		expect(maxBounds.x + maxBounds.width).toBeLessThanOrEqual(chatBounds.x);
		expect(maxBounds.y).toBe(chatBounds.y);
		await expect(editor.locator('[data-action-id="sessions.toggleSessionPart"]')).toHaveCount(0);
		await maximize.press('ArrowRight');
		await expect(maximize).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(toggle).toBeFocused();
		await page.keyboard.press('ArrowLeft');
		await expect(toggle).toBeFocused();
		await page.keyboard.press('Shift+Tab');
		await expect(maximize).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(conversation).toBeHidden();
		await expectEmptyGroup();
		await expect(restore).toBeFocused();
		await expect(restore).toHaveAttribute('aria-pressed', 'true');
		await expect.poll(() => restore.boundingBox()).toEqual(maxBounds);
		await restore.press('Enter');
		await expect(conversation).toBeVisible();
		await expectEmptyGroup();
		await expect(maximize).toBeFocused();
		await mode.getByRole('button', { name: 'Code', exact: true }).click();
		await expect(editor).toBeHidden();
		await expect(maximize).toHaveCount(0);
		await expectCenteredTitlebarIcon(toggle);
		await expect(toggle.locator('[data-ash-icon-id="layout-sidebar-right-off"]')).toBeVisible();
		const closedBounds = (await toggle.boundingBox())!;

		await toggle.press('Enter');
		await expect(toggle).toHaveAttribute('aria-pressed', 'true');
		await page.mouse.move(16, 180);
		await expect(toggle).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(toggle.locator('[data-ash-icon-id="layout-sidebar-right"]')).toBeVisible();
		await toggle.hover();
		await expect(toggle).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await page.mouse.move(16, 180);
		await expect(toggle).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(editor).toBeVisible();
		await expect(titlebar.locator('.ash-editor-group-header')).toHaveCount(0);
		await expectEmptyGroup();
		const filesCard = emptyActions.getByRole('button', { name: '文件', exact: true });
		await expect(filesCard).toHaveText('文件');
		await page.clock.install();
		await filesCard.hover();
		await page.clock.runFor(500);
		await expect(page.getByRole('tooltip')).toContainText('文件');
		await expect(searchFilesCard).toHaveCount(0);
		await expect(emptyActions.getByRole('button', { name: '新建文件', exact: true })).toHaveCount(0);
		await expect(emptyActions.getByRole('button', { name: '通讯录', exact: true })).toBeEnabled();
		const simulatorCard = emptyActions.getByRole('button', { name: 'iOS 模拟器', exact: true });
		await expect(simulatorCard).toBeVisible();
		await expect(simulatorCard).toBeDisabled();
		await expect(editor.getByRole('button', { name: '变更', exact: true })).toBeVisible();
		await expect(page.locator('[data-action-id="workbench.action.toggleMaximizeEditorGroup"]')).toHaveCount(0);
		await addTab.press('Enter');
		await expect(page.getByRole('menuitem', { name: '文件', exact: true })).toBeVisible();
		await expect(searchFilesMenuItem).toHaveCount(0);
		await expect(page.getByRole('menuitem', { name: '新建文件', exact: true })).toHaveCount(0);
		await expect(page.getByRole('menuitem', { name: '变更', exact: true })).toBeVisible();
		await expect(page.getByRole('menuitem', { name: '通讯录', exact: true })).toBeEnabled();
		const simulatorMenuItem = page.getByRole('menuitem', { name: 'iOS 模拟器', exact: true });
		await expect(simulatorMenuItem).toBeVisible();
		await expect(simulatorMenuItem).toBeDisabled();
		await page.keyboard.press('Escape');
		await expect(addTab).toBeFocused();
		await expect(editor.locator('[data-action-id="ash.sessions.hideTool"]')).toHaveCount(0);
		const originalWidth = (await editor.boundingBox())!.width;
		expect(Math.abs(originalWidth - (await conversation.boundingBox())!.width)).toBeLessThanOrEqual(1);
		await expectCenteredTitlebarIcon(maximize);
		await maximize.press('Enter');
		await expect(conversation).toBeHidden();
		await expect(editor).toBeVisible();
		await expectEmptyGroup();
		await expect.poll(async () => (await editor.boundingBox())!.width).toBeGreaterThan(originalWidth);
		await restore.press('Enter');
		await expect(conversation).toBeVisible();
		await expectEmptyGroup();
		await expect.poll(async () => (await editor.boundingBox())!.width).toBeCloseTo(originalWidth, 0);
		await addTab.focus();
		for (const width of [1440, 1060, 480, 1440]) {
			await page.setViewportSize({ width, height: 900 });
			await expectEmptyGroup();
			if (width === 480) {
				// Only the editor fits, so the titlebar can host its tab strip.
				await expect(conversation).toBeHidden();
				await expect(titlebar.getByRole('button', { name: '添加标签页', exact: true })).toBeFocused();
			} else {
				await expect(conversation).toBeVisible();
			}
			await expect(addTab).toBeFocused();
		}
		await expect(panel).toHaveCSS('-webkit-app-region', 'no-drag');
		await expect(toggle).toBeInViewport({ ratio: 1 });
		await expect.poll(() => toggle.boundingBox()).toEqual(closedBounds);
		await page.mouse.click(closedBounds.x + closedBounds.width / 2, closedBounds.y + closedBounds.height / 2);
		await expect(editor).toBeHidden();
		await expect(editorRegion).toBeHidden();
		await expect.poll(() => toggle.boundingBox()).toEqual(closedBounds);
		await toggle.press('Enter');
		await expectEmptyGroup();
		await expect.poll(async () => (await editor.boundingBox())!.width).toBeCloseTo(originalWidth, 0);

		const chat = mode.getByRole('button', { name: 'Ash', exact: true });
		const code = mode.getByRole('button', { name: 'Code', exact: true });
		await chat.click();
		await expect(chat).toHaveAttribute('aria-pressed', 'true');
		await expectEmptyGroup();
		await expect(searchFilesCard).toBeVisible();
		await expect(editor.getByRole('button', { name: '变更', exact: true })).toHaveCount(0);
		await expect(toggle).toHaveAttribute('aria-pressed', 'true');
		await maximize.click();
		await expect(conversation).toBeHidden();
		await toggle.click();
		await expect(editor).toBeHidden();
		await expect(conversation).toBeVisible();
		await expect(restore).toHaveCount(0);
		await code.click();
		await expectEmptyGroup();
		await expect(toggle).toHaveAttribute('aria-pressed', 'true');
		await chat.click();
		await expect(editor).toBeHidden();
		await expect(toggle).toHaveAttribute('aria-pressed', 'false');
		await expect.poll(() => toggle.boundingBox()).toEqual(chatBounds);
	});

	test('The empty Code editor area offers tools and commits only the chosen editor', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const titlebar = page.locator('[data-part="titlebar"]');
		const more = titlebar.locator('.ash-sessions-titlebar-right').getByRole('button', { name: '更多操作', exact: true });
		const sidePanel = titlebar.getByRole('button', { name: '切换侧面板', exact: true });
		const editor = page.locator('[data-part="editor"]');
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.setWorkspaceFolderCount(0));
		await expect(editor.locator('.ash-empty-editor-group-add-tab')).toHaveCount(0);
		await sidePanel.press('Enter');
		await expect(editor.locator('.ash-empty-editor-group-add-tab')).toHaveCount(1);
		const open = editor.locator('.ash-empty-editor-group-add-tab:visible');
		const group = editor.locator('.ash-editor-group').filter({ has: page.locator('.ash-empty-editor-group-add-tab:visible') });
		await expect(titlebar.getByRole('button', { name: '添加标签页', exact: true })).toBeVisible();
		await expect(group.locator('.ash-editor-group-header')).toBeHidden();
		const files = open.getByRole('button', { name: '文件', exact: true });
		const changes = open.getByRole('button', { name: '变更', exact: true });
		await expect(open.getByRole('button').and(page.locator(':focus'))).toHaveCount(0);
		await expect(group).toHaveCSS('outline-style', 'none');
		await files.press('ArrowRight');
		await expect(changes).toBeFocused();
		const searchButton = open.getByRole('button', { name: '搜索', exact: true });
		await expect(open.getByRole('button', { name: '侧边聊天', exact: true })).toBeEnabled();
		await expect(open.getByRole('button', { name: 'iOS 模拟器', exact: true })).toBeDisabled();
		await expect(searchButton).toHaveCount(0);
		await expect(page.locator('.ash-editor-tab-strip:visible').getByRole('tab')).toHaveCount(0);
		await page.evaluate(() => window.ashSessionsIntegration.setWorkspaceFolderCount(1));
		await expect(more).toHaveCount(0);
		await expect(searchButton).toBeVisible();
		const nextRowStart = open.getByRole('button').nth(3);
		const firstCard = (await files.boundingBox())!;
		const nextCard = (await changes.boundingBox())!;
		const lowerCard = (await nextRowStart.boundingBox())!;
		expect(nextCard.y).toBe(firstCard.y);
		expect(nextCard.x).toBeGreaterThan(firstCard.x + firstCard.width);
		expect(lowerCard.x).toBe(firstCard.x);
		expect(lowerCard.y).toBeGreaterThan(firstCard.y + firstCard.height);
		await files.press('ArrowDown');
		await expect(nextRowStart).toBeFocused();
		await nextRowStart.press('ArrowUp');
		await expect(files.and(page.locator(':focus-visible'))).toBeFocused();
		await searchButton.press('Enter');
		await expect(page.locator('[data-editor-tool="search"] .ash-search-editor:visible')).toBeVisible();
		await expect(open).toBeHidden();
		await expect(page.getByRole('tab', { name: '文件', exact: true })).toHaveCount(0);
		const searchTab = page.getByRole('tab', { name: '搜索编辑器', exact: true });
		await expect(searchTab).toHaveAttribute('aria-selected', 'true');
		await searchTab.press('Delete');
		await expect(searchTab).toHaveCount(0);
		await expect(editor).toBeHidden();
		await expect(sidePanel).toHaveAttribute('aria-pressed', 'false');
		await sidePanel.press('Enter');
		await expect(editor).toBeVisible();
		await expect(open.getByRole('button').and(page.locator(':focus'))).toHaveCount(0);
		const emptyBounds = await editor.boundingBox();
		await changes.click();
		await expect(editor.locator('.ash-session-changes-editor')).toBeVisible();
		await expect(open).toBeHidden();
		expect(await editor.boundingBox()).toEqual(emptyBounds);
	});

	test('Chat rechecks titlebar capacity when the configured tab width changes', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 960, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const titlebar = page.locator('[data-part="titlebar"]');
		const editor = page.locator('[data-part="editor"]');
		await titlebar.getByRole('button', { name: 'Toggle Side Panel', exact: true }).click();
		await editor.locator('.ash-empty-editor-group-add-tab').getByRole('button', { name: 'Files', exact: true }).click();
		const filesTab = { name: 'Files', exact: true };
		const hostedTab = titlebar.getByRole('tab', filesTab);
		await expect(hostedTab).toBeVisible();
		await expectTitlebarSeparator(editor, titlebar);
		await hostedTab.focus();

		const tabWidth = Math.ceil((await editor.boundingBox())!.width);
		await page.evaluate(async width => {
			const update = window.ashSessionsIntegration.updateConfiguration;
			await update('workbench.editor.tabSizingFixedMaxWidth', width);
			await update('workbench.editor.tabSizingFixedMinWidth', width);
			await update('workbench.editor.tabSizing', 'fixed');
		}, tabWidth);
		await expect(editor.getByRole('tab', filesTab)).toBeFocused();
		await expect(hostedTab).toHaveCount(0);
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.editor.tabSizing', 'fit'));
		await expect(hostedTab).toBeFocused();
	});

	test('Editor progress overlays the hosted and local header separators without resizing content', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.goto('/sessions.html?multiHost');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const titlebar = page.locator('[data-part="titlebar"]');
		const editor = page.locator('[data-part="editor"]');
		await titlebar.getByRole('button', { name: 'Toggle Side Panel', exact: true }).click();
		await editor.locator('.ash-empty-editor-group-add-tab:visible').getByRole('button', { name: 'Files', exact: true }).press('Enter');
		await editor.locator('.ash-empty-file-editor').getByRole('button', { name: 'New File', exact: true }).press('Enter');
		const tab = titlebar.getByRole('tab', { name: 'Untitled-1', exact: true });
		await tab.focus();
		const content = editor.locator('.ash-editor-group-content:visible');
		const before = await content.boundingBox();
		const bar = editor.getByRole('progressbar', { name: 'Loading editor' });
		async function expectOverlay(header: Locator) {
			await expect(bar).toBeVisible();
			await expect(bar).toHaveCSS('pointer-events', 'none');
			await expect.poll(() => bar.boundingBox()).toEqual(await header.evaluate(node => {
				const line = getComputedStyle(node, '::after');
				const box = node.getBoundingClientRect();
				const height = parseFloat(line.borderBottomWidth);
				return { x: box.left, y: box.bottom - parseFloat(line.bottom) - height, width: box.width, height };
			}));
		}
		const opening = await page.evaluateHandle(() => window.ashSessionsIntegration.multiHost!.openSlowEditor());
		try {
			await expectOverlay(page.locator('.ash-desktop-editor.ash-editor-group-header-host'));
			expect(await content.boundingBox()).toEqual(before);
			await expect(tab).toBeFocused();
			await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
			await expect(bar).toHaveCSS('opacity', '0.38');
			await expect(bar).toHaveCSS('background-size', '53% 100%');
			const positionAt = (time: number) => bar.evaluate((node, elapsed) => {
				const glide = node.getAnimations().find(animation => animation instanceof CSSAnimation)!;
				glide.pause();
				glide.currentTime = elapsed;
				return parseFloat(getComputedStyle(node).backgroundPositionX);
			}, time);
			// The two-second sweep starts 400 ms into its first pass.
			expect(await positionAt(0)).toBeLessThan(0);
			expect(await positionAt(1500)).toBeGreaterThan(100);
			expect(await positionAt(600)).toBeCloseTo(50);
			await page.screenshot({ path: browser.info.outputPath('hosted-progress.png') });
			await page.emulateMedia({ reducedMotion: 'reduce' });
			await expect(bar).toHaveCSS('animation-name', 'none');
			await expect(bar).toHaveCSS('background-position-x', '50%');
			await expect(bar).toHaveCSS('background-size', '50% 100%');
			for (const theme of ['ash-dark', 'ash-light', 'ash-high-contrast-light', 'ash-high-contrast-dark']) {
				await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
				await expect(bar).toHaveCSS('height', '1px');
				await expect(bar).toHaveCSS('opacity', theme.startsWith('ash-high-contrast') ? '1' : '0.38');
				// Measure the painted line, including the separator underneath the gradient.
				const contrast = await page.evaluate(async bytes => {
					const image = await createImageBitmap(new Blob([Uint8Array.from(bytes)]));
					const context = new OffscreenCanvas(image.width, 1).getContext('2d')!;
					context.drawImage(image, 0, 0);
					const pixel = (x: number) => context.getImageData(Math.floor(image.width * x), 0, 1, 1).data;
					const edge = pixel(0.1);
					const distance = (x: number) => pixel(x).reduce((sum, value, i) => sum + Math.abs(value - edge[i]), 0);
					return { left: distance(0.375), center: distance(0.5), right: distance(0.625) };
				}, [...await bar.screenshot()]);
				expect(Math.min(contrast.left, contrast.right), theme).toBeGreaterThan(0);
				expect(contrast.center, theme).toBeGreaterThan(Math.max(contrast.left, contrast.right));
			}
			await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
			await expect(bar).toHaveCSS('opacity', '1');
			await expect(bar).toHaveCSS('background-image', /^linear-gradient\((.+), \1\)$/);
			await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });
			await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
			await tab.press('Alt+Enter');
			await expect(editor.locator('.ash-sticky-editor-tabs-row').getByRole('tab', { name: 'Untitled-1' })).toBeFocused();
			const localHeader = editor.locator('.ash-editor-group-header:visible');
			await expectOverlay(localHeader);
			await page.setViewportSize({ width: 1100, height: 780 });
			await expectOverlay(localHeader);
			expect(await positionAt(600)).toBeCloseTo(50);
			await page.screenshot({ path: browser.info.outputPath('local-progress.png') });
		} finally {
			await opening.evaluate(task => task.resume());
			await opening.dispose();
		}
		await expect(bar).toHaveCount(0);
		await expect(editor.locator('.ash-editor-progress:visible')).toHaveCount(0);
		await expect(editor.getByRole('tab', { name: 'Overview.txt' })).toBeVisible();
	});

	test('Code moves two tab rows into the editor and keeps the focused tab through pin and unpin', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const titlebar = page.locator('[data-part="titlebar"]');
		const editor = page.locator('[data-part="editor"]');
		await titlebar.getByRole('button', { name: 'Toggle Side Panel', exact: true }).click();
		await editor.locator('.ash-empty-editor-group-add-tab:visible').getByRole('button', { name: 'Files', exact: true }).press('Enter');
		const files = page.getByRole('tab', { name: 'Files', exact: true });
		const newFile = editor.locator('.ash-empty-file-editor').getByRole('button', { name: 'New File', exact: true });
		await newFile.press('Enter');
		await files.click();
		await newFile.press('Enter');
		const file = { name: 'Untitled-1', exact: true };
		const fileInTitlebar = titlebar.getByRole('tab', file);
		await fileInTitlebar.focus();
		await fileInTitlebar.press('Alt+Enter');

		const pinnedTab = editor.locator('.ash-sticky-editor-tabs-row').getByRole('tab', file);
		await expect(pinnedTab).toBeFocused();
		await expect(editor.locator('.ash-editor-tab-strip .ash-tab-list-inset:visible')).toHaveCount(2);
		await expect(editor.locator('.ash-ordinary-editor-tabs-row').getByRole('tab', { name: 'Untitled-2', exact: true })).toBeVisible();
		await expect(editor.getByRole('button', { name: 'Add Tab', exact: true })).toBeVisible();
		await expect(titlebar.getByRole('tab')).toHaveCount(0);
		await expect(titlebar.getByRole('button', { name: 'Add Tab', exact: true })).toHaveCount(0);
		await expect(editor.locator('.ash-editor-local-tabs').getByRole('button', { name: 'Maximize Side Panel', exact: true })).toBeVisible();
		await expect(titlebar.getByRole('button', { name: 'Maximize Side Panel', exact: true })).toHaveCount(0);

		await pinnedTab.press('Alt+Enter');
		await expect(fileInTitlebar).toBeFocused();
		await expect(titlebar.getByRole('button', { name: 'Maximize Side Panel', exact: true })).toBeVisible();
		await expect(titlebar.getByRole('tab', { name: 'Untitled-2', exact: true })).toBeVisible();
	});

	test('Code Add Tab keeps Search, Changes and the existing document in the same group', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1680, height: 900 });
		await page.goto('/sessions.html?multiHost&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const newSession = page.locator('[data-action-id="sessions.newSession"] button');
		await newSession.click();
		await expect(newSession).toHaveAttribute('aria-current', 'page');
		await page.evaluate(() => window.ashSessionsIntegration.setWorkspaceFolderCount(1));
		const titlebar = page.locator('[data-part="titlebar"]');
		const sidePanel = titlebar.getByRole('button', { name: '切换侧面板', exact: true });
		await expect(sidePanel).toHaveAttribute('aria-pressed', 'false');
		await sidePanel.press('Enter');
		const editor = page.locator('[data-part="editor"]');
		const empty = editor.locator('.ash-empty-editor-group-add-tab:visible');
		const tabs = page.locator('.ash-editor-tab-strip:visible').getByRole('tab');
		const addTab = page.locator('.ash-editor-tab-strip:visible').getByRole('button', { name: '添加标签页', exact: true });
		await expect(tabs).toHaveCount(0);
		await expect(empty).toBeVisible();
		await addTab.press('Enter');
		await page.getByRole('menuitem', { name: '文件', exact: true }).press('Enter');
		await editor.locator('.ash-empty-file-editor').getByRole('button', { name: '新建文件', exact: true }).press('Enter');
		await expect(tabs).toHaveText(['文件', 'Untitled-1']);
		await expect(empty).toHaveCount(0);
		await addTab.press('Enter');
		await expect(tabs).toHaveText(['文件', 'Untitled-1']);
		await page.getByRole('menuitem', { name: '搜索', exact: true }).click();
		await expect(editor.locator('.ash-search-editor:visible')).toBeVisible();
		const strip = titlebar.locator('.ash-editor-tab-strip');
		await expect(strip.getByRole('tab')).toHaveText(['文件', 'Untitled-1', '搜索编辑器']);
		const inactiveTab = strip.locator('.ash-tab').nth(1);
		await expect(inactiveTab).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(inactiveTab).toHaveCSS('box-shadow', 'none');
		await expect(inactiveTab).toHaveCSS('content', 'none', { pseudo: 'before' });
		await expect(inactiveTab.locator('.ash-tab-close-action')).toBeHidden();
		await inactiveTab.hover();
		await expect(inactiveTab).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(inactiveTab).toHaveCSS('box-shadow', 'none');
		await expect(inactiveTab.locator('.ash-tab-close-action')).toBeVisible();
		await expectCloseSurface(inactiveTab);
		await expectTitleClearOfClose(inactiveTab);
		await page.mouse.move(0, 100);
		await expect(inactiveTab).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(strip.getByRole('tab', { name: '搜索编辑器', exact: true })).toHaveAttribute('aria-selected', 'true');
		await expect(editor.locator('[data-editor-tool]:visible')).toHaveCount(1);
		await addTab.press('Enter');
		await page.getByRole('menuitem', { name: '搜索', exact: true }).press('Enter');
		const searchTabs = strip.getByRole('tab', { name: '搜索编辑器', exact: true });
		await expect(searchTabs).toHaveCount(2);
		await expect(searchTabs.last()).toHaveAttribute('aria-selected', 'true');
		await searchTabs.last().press('Delete');
		await expect(searchTabs).toHaveCount(1);
		await addTab.press('Enter');
		await page.getByRole('menuitem', { name: '变更', exact: true }).press('Enter');
		await expect(strip.getByRole('tab')).toHaveText(['文件', 'Untitled-1', '搜索编辑器', '更改']);
		await expect(strip.getByRole('tab', { name: '更改', exact: true })).toHaveAttribute('aria-selected', 'true');
		await expect(editor.locator('.ash-session-changes-editor:visible')).toHaveCount(1);
		await expect(editor.locator('[data-editor-tool]:visible')).toHaveCount(1);
		await addTab.press('Enter');
		await page.getByRole('menuitem', { name: '变更', exact: true }).press('Enter');
		await expect(strip.getByRole('tab')).toHaveText(['文件', 'Untitled-1', '搜索编辑器', '更改']);
		await expect(empty).toHaveCount(0);
		const changes = strip.locator('.ash-tab.checked');
		for (const theme of ['ash-light', 'ash-dark']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await changes.hover();
			await expectCloseSurface(changes);
			await expectTitleClearOfClose(changes);
			await changes.locator('.ash-tab-close-action button').hover();
			await expectCloseSurface(changes);
		}
		await page.setViewportSize({ width: 1280, height: 900 });
		const more = strip.getByRole('button', { name: '更多标签页', exact: true });
		await expect(more).toBeVisible();
		await expect(changes).toBeInViewport({ ratio: 1 });
		await more.press('ArrowDown');
		await expect(page.getByRole('menu')).toBeVisible();
		await page.setViewportSize({ width: 1680, height: 900 });
		await expect(strip.getByRole('tab', { name: '更改', exact: true })).toBeFocused();
		await expect(more).toBeHidden();
		await expect(page.getByRole('menu')).toBeHidden();
	});

	test('Maximized Code tools open Side Chat from Add Tab and restore the conversation controls', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/sessions.html?multiHost');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		const titlebar = page.locator('[data-part="titlebar"]');
		const conversation = page.locator('[data-part="sessions"]');
		const editor = page.locator('[data-part="editor"]');
		const actions = titlebar.getByRole('toolbar', { name: 'Session actions', exact: true });
		const info = actions.getByRole('button', { name: 'Toggle session information', exact: true });
		const expectInfoInsetFromDivider = async (): Promise<void> => {
			await expect(info).toBeVisible();
			await expect.poll(async () => {
				const bounds = (await info.boundingBox())!;
				return (await editor.boundingBox())!.x - bounds.x - bounds.width;
			}).toBeCloseTo(8, 0);
		};
		await titlebar.getByRole('button', { name: 'Toggle Side Panel', exact: true }).press('Enter');
		await expectInfoInsetFromDivider();
		await titlebar.getByRole('button', { name: 'Maximize Side Panel', exact: true }).press('Enter');
		await expect(conversation).toBeHidden();
		await expect(info).toHaveCount(0);
		await expect(editor.locator('.ash-empty-editor-group-add-tab:visible').getByRole('button', { name: 'Side Chat', exact: true })).toBeEnabled();

		const addTab = page.locator('.ash-editor-tab-strip:visible').getByRole('button', { name: 'Add Tab', exact: true });
		await addTab.press('Enter');
		await page.getByRole('menuitem', { name: 'Side Chat', exact: true }).press('Enter');
		const sideChat = editor.locator('.ash-session-side-chat-editor');
		const input = sideChat.getByRole('textbox');
		await expect(input).toBeFocused();
		await expect(conversation).toBeHidden();

		await titlebar.getByRole('button', { name: 'Restore Side Panel Size', exact: true }).press('Enter');
		await expect(conversation).toBeVisible();
		await expect(sideChat).toBeVisible();
		await expectInfoInsetFromDivider();
		const rightControls = titlebar.locator('.ash-sessions-titlebar-right');
		await expect(rightControls.getByRole('button', { name: 'Toggle session information', exact: true })).toHaveCount(0);
		await expectCenteredTitlebarIcon(info);
		await info.press('Enter');
		const rail = conversation.getByRole('complementary', { name: 'Session information', exact: true });
		const close = rail.getByRole('button', { name: 'Close session information', exact: true });
		await expect(close).toBeFocused();
		await close.press('Enter');
		await expect(rail).toBeHidden();
		await expect(info).toBeFocused();

		const footer = page.locator('[data-part="sidebar"]').getByRole('toolbar', { name: 'Sidebar actions', exact: true });
		const accounts = footer.getByRole('button', { name: 'Accounts', exact: true });
		await expect(accounts).toBeVisible();
		await expect(accounts).toHaveAttribute('aria-haspopup', 'menu');
		await expect(titlebar.getByRole('button', { name: 'Accounts', exact: true })).toHaveCount(0);
	});

	test('mouse side buttons traverse the Sessions navigation history', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sessionMode=chat');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(async () => {
			const host = window.ashSessionsIntegration.multiHost!;
			await host.open('Host A');
			await host.open('Host B');
		});
		const selected = page.locator('.ash-sessions-list-item[aria-current="page"]');
		await expect(selected).toContainText('Task from Host B');
		await selected.focus();
		await selected.dispatchEvent('mousedown', { button: 3, bubbles: true, cancelable: true });
		await expect(selected).toContainText('Task from Host A');
		await selected.focus();
		await selected.dispatchEvent('mousedown', { button: 4, bubbles: true, cancelable: true });
		await expect(selected).toContainText('Task from Host B');
	});

	test('ignoring an attention alert survives reloading the Sessions window', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&blockedTitlebar');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.showAttentionDraft());
		const attention = page.getByRole('button', { name: '1 session requires attention' });
		await attention.press('Enter');
		await page.getByRole('button', { name: 'Ignore all current alerts' }).click();
		await expect(attention).toHaveCount(0);
		await page.reload();
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.showAttentionDraft());
		await expect(page.locator('.ash-sessions-titlebar-widget').getByRole('button', { name: 'More chat actions (New Chat)', exact: true })).toBeVisible();
		await expect(attention).toHaveCount(0);
	});

	async function openLongAttentionList() {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&projectNeedsInput&longSessionList');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.showAttentionDraft());
		const attention = page.getByRole('button', { name: '81 sessions require attention' });
		await expect(attention).toBeVisible();
		const start = await page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls.length);
		await attention.press('Enter');
		const popup = page.getByRole('dialog', { name: 'Sessions requiring attention' });
		const search = popup.getByRole('searchbox');
		const list = popup.getByRole('listbox');
		const rows = list.getByRole('option');
		const viewport = popup.locator('.ash-list-scrollable > .ash-scrollbar-viewport');
		await expect(rows.first()).toHaveAttribute('aria-setsize', '81');
		const height = await rows.first().evaluate(row => row.getBoundingClientRect().height);
		return { popup, search, list, rows, viewport, height, start };
	}

	test('the attention list virtualizes rows and their subscriptions as the user scrolls', async () => {
		const { page } = browser;
		const { popup, search, rows, viewport, height, start } = await openLongAttentionList();
		const subscriptions = (method: string) => page.evaluate(({ start, method }) => window.ashSessionsIntegration.multiHost!.calls.slice(start)
			.filter(call => call.method === method && call.sessionId.startsWith('history-')).length, { start, method });
		expect(await rows.count()).toBeLessThan(81);
		await expect.poll(() => subscriptions('subscribe')).toBeGreaterThan(0);
		expect(await subscriptions('subscribe')).toBeLessThan(80);
		expect(await viewport.evaluate(element => element.clientHeight)).toBe(8 * height);

		await page.setViewportSize({ width: 640, height: 400 });
		await expect.poll(() => viewport.evaluate(element => element.clientHeight)).toBeLessThan(8 * height);
		await expect(viewport).toBeInViewport({ ratio: 1 });
		const searchTop = await search.evaluate(element => element.getBoundingClientRect().top);
		await expect(rows.first()).toHaveAttribute('aria-posinset', '1');
		await viewport.hover();
		await page.mouse.wheel(0, 15 * height);
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
		await expect.poll(() => subscriptions('unsubscribe')).toBeGreaterThan(0);
		expect(Number(await rows.first().getAttribute('aria-posinset'))).toBeGreaterThan(1);
		expect(await search.evaluate(element => element.getBoundingClientRect().top)).toBe(searchTop);
		await search.press('Escape');
		await expect(popup).toHaveCount(0);
		await expect.poll(() => subscriptions('unsubscribe')).toBe(await subscriptions('subscribe'));
	});

	test('the attention list reveals keyboard focus after ignoring the last alert and shrinks to the filtered results', async () => {
		const { search, list, rows, viewport, height } = await openLongAttentionList();
		await search.press('ArrowDown');
		await list.press('End');
		await expect(rows.last()).toHaveAttribute('aria-posinset', '81');
		await expect(rows.last()).toBeInViewport({ ratio: 1 });
		await expect(list).toHaveAttribute('aria-activedescendant', (await rows.last().getAttribute('id'))!);
		await list.press('Delete');
		await expect(rows.last()).toHaveAttribute('aria-setsize', '80');
		await expect(rows.last()).toHaveAttribute('aria-posinset', '80');
		await expect(list).toHaveAttribute('aria-activedescendant', (await rows.last().getAttribute('id'))!);
		await expect(rows.last()).toBeInViewport({ ratio: 1 });

		await search.fill('Thread 42');
		await expect(rows).toHaveCount(1);
		await expect(rows.first()).toHaveAccessibleName(/Thread 42/);
		await expect(rows.first()).toBeInViewport({ ratio: 1 });
		expect(await viewport.evaluate(element => element.clientHeight)).toBe(height);
		await search.press('Escape');
		await expect(rows.first()).toHaveAttribute('aria-setsize', '80');
		await expect(search).toBeFocused();
	});

	test('the attention row yields to its action tooltip and resumes previewing on the label', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&blockedTitlebar');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.showAttentionDraft());
		await page.getByRole('button', { name: '1 session requires attention' }).press('Enter');
		const row = page.locator('.ash-blocked-row');
		const label = row.locator(':scope > span');
		const ignore = row.getByRole('button', { name: 'Ignore this alert' });
		await expect(row).toHaveCSS('height', '36px');
		await expect(row).toHaveCSS('border-radius', '8px');
		await expect(ignore).toHaveCSS('border-radius', '6px');
		await page.clock.install();
		await page.clock.pauseAt(new Date());
		await label.hover();
		await page.clock.runFor(300);
		await ignore.hover();
		await page.clock.runFor(500);
		await expect(page.getByRole('tooltip')).toHaveText('Ignore this alert');
		await label.hover();
		await page.clock.runFor(500);
		await expect(page.locator('.ash-session-summary-hover')).toContainText('Task from Host B');
	});

	test('the attention list shows host details and approves only the offered request without opening the session', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&blockedTitlebar&inlineApproval');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.showAttentionDraft());
		await page.getByRole('button', { name: '1 session requires attention' }).press('Enter');
		const popup = page.locator('.ash-blocked-sessions');
		await popup.locator('.ash-blocked-row > span').hover();
		await expect(page.locator('.ash-session-summary-hover')).toContainText('Task from Host B');
		const approval = popup.locator('.ash-flat-session-approval');
		await expect(approval.locator('pre')).toContainText('cat ["release notes.md"]');
		await expect(approval.getByRole('button')).toHaveCount(2);
		const viewport = popup.locator('.ash-list-scrollable > .ash-scrollbar-viewport');
		const row = popup.getByRole('option');
		const collapsed = await row.locator('.ash-blocked-row').evaluate(element => element.getBoundingClientRect().height);
		await expect.poll(() => viewport.evaluate(element => element.clientHeight)).toBeGreaterThan(collapsed);
		await expect(approval).toBeInViewport({ ratio: 1 });
		await approval.getByRole('button', { name: 'Approve once' }).click();
		await expect.poll(() => page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls
			.filter(call => call.method === 'approveOnce').map(call => call.host))).toEqual(['Host B']);
		await expect(approval).toHaveCount(0);
		await expect.poll(() => viewport.evaluate(element => element.clientHeight)).toBe(collapsed);
		await expect(popup).toBeVisible();
	});

	test('the attention list opens the blocked session on its host and clears the visible item', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sessionMode=chat&blockedTitlebar');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.showAttentionDraft());
		const widget = page.locator('.ash-sessions-titlebar-widget');
		const attention = widget.getByRole('button', { name: '1 session requires attention' });
		await expect(attention).toBeVisible();
		const sessions = page.locator('[data-part="sessions"]');
		await expectNoTitlebarSeparator(sessions);
		const picker = page.getByRole('dialog', { name: 'Sessions requiring attention' });
		await expectTitlebarDismissal(() => attention.press('Enter'), picker);
		await attention.press('Enter');
		const search = picker.getByRole('searchbox');
		await expect(search).toBeFocused();
		await search.fill('no such task');
		await expect(picker.getByText('No matching sessions')).toBeVisible();
		await search.press('Escape');
		await expect(picker.getByRole('option')).toHaveCount(1);
		await search.press('Escape');
		await expect(attention).toBeFocused();
		await attention.press('Enter');
		await expect(picker.getByText('Task from Host B', { exact: true })).toBeVisible();
		await expect(picker.getByText('Needs input', { exact: false })).toBeVisible();
		expect(await picker.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
		await page.keyboard.press('ArrowDown');
		await expect(picker.getByRole('listbox')).toBeFocused();
		await page.keyboard.press('ArrowUp');
		await expect(search).toBeFocused();
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Enter');
		await expect(page.locator('.ash-sessions-list-item[aria-current="page"]').filter({ hasText: 'Task from Host B' })).toBeVisible();
		await expect(attention).toHaveCount(0);
		await expectTitlebarSeparator(sessions, page.locator('[data-part="titlebar"]'));
		await page.locator('[data-action-id="sessions.newSession"] button').click();
		await expect(attention).toBeVisible();
		await expectNoTitlebarSeparator(sessions);
	});

	test('the titlebar renames the active session in Chinese', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host B'));
		const widget = page.locator('.ash-sessions-titlebar-widget');
		const button = widget.getByRole('button', { name: '更多会话操作（Task from Host B）' });
		const title = widget.locator('.ash-sessions-titlebar-conversation-title');
		const rename = page.getByRole('menuitem', { name: '重命名', exact: true });
		const input = widget.getByRole('textbox', { name: '会话名称' });
		const titlebarContent = page.locator('.ash-sessions-titlebar-session-content');
		await expect(title).toHaveText('Task from Host B');
		await expect(button).toBeVisible();
		const titleBounds = (await title.boundingBox())!;
		const buttonBounds = (await button.boundingBox())!;
		const contentBounds = (await titlebarContent.boundingBox())!;
		const toolbar = widget.getByRole('toolbar', { name: '会话操作', exact: true });
		const toolbarBounds = (await toolbar.boundingBox())!;
		const leftInset = titleBounds.x - contentBounds.x;
		expect(leftInset).toBeCloseTo(8, 0);
		expect(buttonBounds.x + buttonBounds.width).toBeLessThan(toolbarBounds.x);
		expect(toolbarBounds.x + toolbarBounds.width).toBeCloseTo(contentBounds.x + contentBounds.width, 0);
		await expect(button.locator('[data-ash-icon-id="ellipsis-large"]')).toBeVisible();
		await expect(title).toHaveCSS('padding', '0px 4px');
		await expect(title).toHaveCSS('cursor', 'text');
		const titleTextLeft = await title.evaluate(element => {
			const style = getComputedStyle(element);
			return element.getBoundingClientRect().left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
		});
		await title.click();
		await expect(button).toHaveAttribute('aria-expanded', 'false');
		await expect(input).toBeHidden();
		await button.press('Enter');
		await expect(button).toHaveAttribute('aria-expanded', 'true');
		await rename.press('Enter');
		await expect(input).toHaveValue('Task from Host B');
		const inputTextLeft = await input.evaluate(element => {
			const style = getComputedStyle(element);
			return element.getBoundingClientRect().left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
		});
		expect(inputTextLeft).toBeCloseTo(titleTextLeft, 0);
		await expectInlineInput(input);
		await expect(input).toBeFocused();
		await expect(page.locator('.ash-quick-input-host:visible')).toHaveCount(0);
		expect((await input.boundingBox())!.x - (await titlebarContent.boundingBox())!.x).toBe(leftInset);
		const initialWidth = (await input.boundingBox())!.width;
		await input.fill('短');
		expect((await input.boundingBox())!.width).toBeLessThan(initialWidth);
		await input.fill('取消此名称'.repeat(40));
		const expandedBounds = (await input.boundingBox())!;
		const availableBounds = (await titlebarContent.boundingBox())!;
		expect(expandedBounds.width).toBeGreaterThan(initialWidth);
		expect(expandedBounds.x + expandedBounds.width).toBeLessThanOrEqual(availableBounds.x + availableBounds.width);
		await input.fill('取消此名称');
		await input.press('Escape');
		await expect(button).toBeFocused();
		await button.press('ArrowDown');
		await rename.press('Enter');
		await input.fill('失焦时取消此名称');
		const mode = page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true });
		await mode.focus();
		await expect(input).toBeHidden();
		await expect(title).toHaveText('Task from Host B');
		await title.dblclick();
		await expect(rename).toBeHidden();
		await expect(input).toBeFocused();
		await expect(input).toHaveValue('Task from Host B');
		const longTitle = '新的会话名称'.repeat(35);
		await input.fill(longTitle);
		const renameHosts = () => page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls
			.filter(call => call.method === 'rename').map(call => call.host));
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.pauseNextRename());
		await input.press('Enter');
		await expect.poll(renameHosts).toEqual(['Host B']);
		await expect(input).not.toBeEditable();
		await input.press('Enter');
		expect(await renameHosts()).toEqual(['Host B']);
		await expect(input).toHaveValue(longTitle);
		await expect(input).not.toBeEditable();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.rejectPausedRename());
		await expect(input).toBeEditable();
		await expect(input).toHaveValue(longTitle);
		await input.press('Enter');
		const renamedButton = widget.getByRole('button', { name: `更多会话操作（${longTitle}）` });
		await expect(renamedButton).toBeVisible();
		await expect(renamedButton).toBeFocused();
		await expect(page.locator('.ash-sessions-list-item[aria-current="page"]')).toContainText(longTitle);
		await expect(title).toHaveText(longTitle);
		expect(await title.evaluate(label => label.scrollWidth > label.clientWidth)).toBe(true);
		await title.hover();
		const tooltip = page.getByRole('tooltip').filter({ hasText: longTitle });
		await expect(tooltip).toBeVisible();
		await expect(tooltip).toHaveCSS('overflow-wrap', 'anywhere');
		expect(await renameHosts()).toEqual(['Host B', 'Host B']);
	});

	test('Escape ends fast tooltip switching until the next pause and arrow navigation still shows hints', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const modes = page.locator('.ash-window-mode-control');
		const ash = modes.getByRole('button', { name: 'Ash', exact: true });
		const code = modes.getByRole('button', { name: 'Code', exact: true });
		const hint = page.getByRole('tooltip');
		await page.clock.install();
		await page.clock.pauseAt(new Date());
		await ash.hover();
		await page.clock.runFor(500);
		await expect(hint).toContainText('Ash');
		await code.hover();
		await page.clock.runFor(10);
		await expect(hint).toContainText('Code');
		await page.keyboard.press('Escape');
		await ash.hover();
		await page.clock.runFor(499);
		expect(await hint.count()).toBe(0);
		await page.clock.runFor(1);
		await expect(hint).toContainText('Ash');
		await ash.click();
		await page.clock.runFor(500);
		expect(await hint.count()).toBe(0);
		await ash.press('ArrowRight');
		await expect(code).toBeFocused();
		await page.clock.runFor(500);
		await expect(hint).toContainText('Code');
	});

	for (const locale of ['en', 'zh-CN']) test(`Mode switcher shows Ash/Code shortcut tooltips, switches via keyboard and keeps sidebar material uniform (${locale})`, async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1280, height: 800 });
		await page.goto(`/sessions.html?locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const modes = page.locator('.ash-window-mode-control');
		const ash = modes.getByRole('button', { name: 'Ash', exact: true });
		const code = modes.getByRole('button', { name: 'Code', exact: true });
		await expect(ash).toHaveAttribute('aria-pressed', 'true');
		await expect(code).toHaveAttribute('aria-pressed', 'false');

		const mac = process.platform === 'darwin';
		const shortcutModifier = mac ? 'Meta+Alt' : 'Control+Alt';
		const expectedModifiers = mac ? ['⌥', '⌘'] : ['Ctrl', 'Alt'];

		await ash.hover();
		const tooltip = page.locator('.ash-hover-compact');
		await expect(tooltip).toBeVisible();
		await expect(tooltip.locator('.ash-hover-action > span').first()).toHaveText('Ash');
		await expect(tooltip.locator('.ash-keybinding-label-keycap kbd')).toHaveText([...expectedModifiers, '←']);

		await code.hover();
		await expect(tooltip.locator('.ash-hover-action > span').first()).toHaveText('Code');
		await expect(tooltip.locator('.ash-keybinding-label-keycap kbd')).toHaveText([...expectedModifiers, '→']);

		await page.keyboard.press(`${shortcutModifier}+ArrowRight`);
		await expect(code).toHaveAttribute('aria-pressed', 'true');
		await expect(ash).toHaveAttribute('aria-pressed', 'false');
		await page.keyboard.press(`${shortcutModifier}+ArrowLeft`);
		await expect(ash).toHaveAttribute('aria-pressed', 'true');
		await expect(code).toHaveAttribute('aria-pressed', 'false');

		const layout = page.locator('.ash-sessions-workbench-layout');
		const sidebar = layout.locator('[data-window-material-sidebar] > .ash-workbench-sidebar');
		const transparent = 'rgba(0, 0, 0, 0)';
		for (const material of ['mica', 'appkit-sidebar', 'sidebar-vibrancy']) {
			await page.evaluate(value => { document.documentElement.dataset.windowMaterial = value; }, material);
			await expect(layout).toHaveCSS('background-image', 'none');
			await expect(layout).toHaveCSS('background-color', transparent);
			await expect(sidebar).toHaveCSS('background-color', transparent);
			await expect(page.locator('.ash-workbench-sessions')).not.toHaveCSS('background-color', transparent);
		}
		await page.evaluate(() => { delete document.documentElement.dataset.windowMaterial; });
		await expect(layout).not.toHaveCSS('background-color', transparent);
	});

	test('Windows reserves the native button width across viewport and zoom changes', async () => {
		const { page } = browser;
		await page.goto('/sessionsTitlebar.html?os=windows');
		await page.waitForFunction(() => !!window.ashSessionsTitlebarFixture);
		const bar = page.locator('[data-part="titlebar"]');
		for (const width of [1280, 640, 1280]) {
			await page.setViewportSize({ width, height: 720 });
			await expect(bar).toHaveCSS('padding-right', '138px');
		}
		await page.evaluate(() => document.body.style.setProperty('--ash-inverse-zoom-factor', String(1 / 1.2)));
		await expect(bar).toHaveCSS('padding-right', '115px');
	});

	for (const os of ['windows', 'mac']) {
		test(`${os} sidebar minimum contains navigation and mode controls as native insets change`, async () => {
			const { page } = browser;
			await page.goto(`/sessionsTitlebar.html?os=${os}`);
			await page.waitForFunction(() => !!window.ashSessionsTitlebarFixture);
			await page.setViewportSize({ width: 640, height: 720 });
			const geometries: [leftInset: number, navigationX: number][] = os === 'mac'
				? [[84, 85], [110, 110], [0, 8], [84, 85]]
				: [[0, 8]];
			for (const [leftInset, navigationX] of geometries) {
				await page.evaluate(() => window.ashSessionsTitlebarFixture.setSidebarWidth(0));
				await page.evaluate(left => window.ashSessionsTitlebarFixture.setInsets(left, 0), leftInset);
				await expect.poll(() =>
					page.locator('.ash-sessions-titlebar-left').evaluate(element => {
						const mode = element.querySelector('.ash-sessions-window-mode')!.getBoundingClientRect();
						const inset = Number.parseFloat(getComputedStyle(element).paddingRight);
						return Math.ceil(mode.right + inset) - window.ashSessionsTitlebarFixture.minimumSidebarWidth;
					}),
				).toBe(0);
				await page.evaluate(() => window.ashSessionsTitlebarFixture.setSidebarWidth(window.ashSessionsTitlebarFixture.minimumSidebarWidth));
				const navigation = (await page.locator('.ash-titlebar-left-actions.ash-sessions-titlebar-actions').boundingBox())!;
				const mode = (await page.locator('.ash-sessions-window-mode').boundingBox())!;
				expect(navigation.x).toBe(navigationX);
				expect(mode.x).toBeGreaterThanOrEqual(navigation.x + navigation.width);
			}
		});

		test(`${os} keeps actions inside the native control area through resize and fullscreen`, async () => {
			const { page } = browser;
			await page.goto(`/sessionsTitlebar.html?os=${os}`);
			await page.waitForFunction(() => !!window.ashSessionsTitlebarFixture);
			await expect(page.locator('.ash-sessions-titlebar-session-content')).toHaveCSS('-webkit-app-region', 'drag');
			const button = page.getByRole('button', { name: 'Session information', exact: true });
			const leftInset = os === 'mac' ? 84 : 0;
			const rightInset = os === 'windows' ? 138 : 0;
			const navigation = page.locator('.ash-titlebar-left-actions.ash-sessions-titlebar-actions');
			if (os === 'mac') await page.evaluate(left => window.ashSessionsTitlebarFixture.setInsets(left, 0), leftInset);
			for (const width of [1280, 640]) {
				await page.setViewportSize({ width, height: 720 });
				for (let theme = 0; theme < 4; theme++) {
					await page.evaluate(index => window.ashSessionsTitlebarFixture.setTheme(index), theme);
					for (const action of await page.locator('[data-part="titlebar"] button:visible').all()) {
						const bounds = (await action.boundingBox())!;
						expect(bounds.x).toBeGreaterThanOrEqual(leftInset);
						expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - rightInset);
					}
					const mode = (await page.locator('.ash-sessions-window-mode').boundingBox())!;
					expect(mode.x + mode.width).toBeLessThanOrEqual(260);
					await expect(page.locator('.ash-sessions-titlebar-right')).toHaveCSS('-webkit-app-region', 'no-drag');
					const bounds = (await button.boundingBox())!;
					const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
					expect(await button.evaluate((element, point) => element.contains(document.elementFromPoint(point.x, point.y)), center)).toBe(true);
				}
			}
			await button.focus();
			await button.press('Enter');
			expect(await page.evaluate(() => window.ashSessionsTitlebarFixture.runs)).toBe(1);
			await browser.info.attach(`${os}-native-titlebar`, { body: await page.screenshot(), contentType: 'image/png' });
			await page.evaluate(() => window.ashSessionsTitlebarFixture.setFullscreen(true));
			await expect(page.locator('[data-part="titlebar"]')).toHaveCSS('padding-left', '0px');
			await expect(page.locator('[data-part="titlebar"]')).toHaveCSS('padding-right', '0px');
			expect((await navigation.boundingBox())!.x).toBe(8);
			const bounds = (await button.boundingBox())!;
			expect(bounds.x + bounds.width).toBeGreaterThan(640 - 40);
			await page.evaluate(() => window.ashSessionsTitlebarFixture.setFullscreen(false));
			await expect(page.locator('[data-part="titlebar"]')).toHaveCSS('padding-left', `${leftInset}px`);
			await expect(page.locator('[data-part="titlebar"]')).toHaveCSS('padding-right', `${rightInset}px`);
			expect((await navigation.boundingBox())!.x).toBe(os === 'mac' ? 85 : 8);
		});
	}
});

suite('Sessions title and mode controls', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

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
		await openSessionsPage(page, 'multiHost&locale=zh-CN&inheritWorkspace');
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

	test('The conversation title menu shows leading icons only at the top level', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 740, height: 680 });
		await openSessionsPage(page, 'multiHost&sessionMode=chat');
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

	test('Sessions titlebar reserves its dimensions and orders component actions', async function () {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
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
			const topGap = modeBounds.y - titlebarBounds!.y;
			const rightGap = sidebarBounds.x + sidebarBounds.width - modeBounds.x - modeBounds.width;
			expect(topGap).toBe(8);
			expect(rightGap).toBe(topGap);
			if (delta < 0) {
				expect(sidebarWidth).toBe(270);
				const lastActionBounds = (await titlebarButtons.last().boundingBox())!;
				expect(modeBounds.x - lastActionBounds.x - lastActionBounds.width).toBeGreaterThanOrEqual(8);
			}
		}
	});

	for (const locale of ['en', 'zh-CN']) test(`Workspace mode selection slides behind stationary icons (${locale})`, async function () {
		const { page, info: testInfo } = browserTests;
		await openSessionsPage(page, `catalog&locale=${locale}`);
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
});
