import { expect, type Locator } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../test/unit/browser/context.js';
import { checkSessionsErrors, openSessionsPage } from './sessionsBrowserTest.js';
import { expectActivityIconSize } from './sessionsLayoutAssertions.js';
import { sessionsSettingsCloseButton, sessionsSettingsNavigation } from '../../../../../test/automation/sessionsSettings.js';
import { QuickAccess } from '../../../../../test/automation/quickaccess.js';
import { Color } from '../../../base/common/color.js';

suite('Sessions window layout', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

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

		await openSessionsPage(page, 'artifacts&artifactExamples&multiHost');
		const navigation = page.locator('.ash-sessions-navigation');
		const mode = page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true });
		const group = page.locator('.ash-sessions-list-more:visible button').first();
		await square(group, 24);
		await navigation.getByRole('button', { name: 'Your library', exact: true }).click();
		const library = page.locator('.ash-library');
		const more = library.locator('.ash-library-card-toolbar button').first();
		await square(more, 28);
		for (const [size, compact] of [[30, 26], [26, 22]] as const) {
			await setSizes(size, compact);
			await square(page.locator('.ash-sessions-titlebar-left').getByRole('button', { name: 'Back', exact: true }), size);
			await expect(mode).toHaveCSS('height', `${size}px`);
			await square(group, compact);
			await square(navigation.getByRole('button', { name: 'New project', exact: true }), compact);
			await square(library.getByRole('button', { name: 'Grid view', exact: true }), size);
			await square(more, size);
		}

		await page.locator('.ash-sessions-titlebar-left').getByRole('button', { name: 'Back', exact: true }).click();
		await mode.click();
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.showSessionActivityBar', true));
		await setSizes(30, 26);
		await square(group, 26);
		await square(page.locator('.ash-session-activity-strip .ash-toolbar button:visible').first(), 26);
		await expect(page.getByRole('button', { name: /^Run on:/ })).toHaveCSS('height', '30px');
		await expect(page.getByRole('button', { name: 'Choose project', exact: true })).toHaveCSS('height', '30px');
	});

	test('catalog pages stay centered as vertical scrollbars appear and disappear', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'search&artifacts&customize');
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
		await openSessionsPage(page, 'customize');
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
		await openSessionsPage(page, 'multiHost&catalog&search&projectPicker&environmentSetup&locale=en');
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
		await openSessionsPage(page, `search&artifacts&customize&locale=${locale}`);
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

	test('Agent Window messages share the form layout and keep one focused action across severities', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'dialogMessages');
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

	test('Product pages show the shared editor area background', async function () {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const navigation = page.locator('.ash-sessions-activity-content');
		const editorHost = page.locator('.ash-desktop-editor');
		const modes = page.locator('.ash-window-mode-control');
		const titlebar = page.locator('[data-part="titlebar"]');
		const catalog = page.locator('[data-part="customview"]');
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			for (const [label, selector] of [['Meetings', '.ash-meetings'], ['Projects', '.ash-projects'], ['Your library', '.ash-library'], ['Customize', '.ash-customize']]) {
				await navigation.getByRole('button', { name: label, exact: true }).click();
				const pageSurface = catalog.locator(selector);
				await expect(pageSurface).toBeVisible();
				const background = await editorHost.evaluate(element => getComputedStyle(element).backgroundColor);
				expect(background).not.toBe('rgba(0, 0, 0, 0)');
				await expect(catalog).toHaveCSS('background-color', background);
				await expect(pageSurface).toHaveCSS('background-color', background);
				await expect(pageSurface).not.toHaveCSS('color', background);
			}
			await modes.getByRole('button', { name: 'Code', exact: true }).click();
			await navigation.getByRole('button', { name: 'More', exact: true }).click();
			await page.getByRole('dialog', { name: 'Customize Sidebar', exact: true }).getByRole('button', { name: 'Discussions', exact: true }).click();
			await expect(editorHost.locator('.ash-contacts-editor')).toBeVisible();
			await expect(titlebar).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(titlebar).toHaveCSS('background-image', 'none');
			await titlebar.getByRole('button', { name: 'Back', exact: true }).click();
			await modes.getByRole('button', { name: 'Ash', exact: true }).click();
		}
	});

	test('Desktop details follow Slides and Design tabs and retain the same host while floating', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await openSessionsPage(page, 'multiHost');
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

	test('Files keeps a single file tree command in overflow and restores the button when the header expands', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
		const header = page.locator('.ash-editor-group-header:visible');
		const toggle = header.getByRole('button', { name: 'Toggle File Tree', exact: true });
		const more = header.getByRole('button', { name: 'More Actions', exact: true });
		await expect(toggle).toBeVisible();
		await toggle.focus();
		await header.evaluate(node => node.style.maxWidth = '48px');
		await expect(toggle).toHaveCount(0);
		await expect(more).toBeFocused();
		await more.press('Enter');
		await expect(page.getByRole('menuitemcheckbox', { name: 'Toggle File Tree', exact: true })).toHaveCount(1);
		await page.keyboard.press('Escape');
		await header.evaluate(node => node.style.removeProperty('max-width'));
		await expect(toggle).toBeVisible();
		await expect(more).toBeFocused();
	});

	test('Files and Changes share a titlebar tab list and keep their commands in the editor', async function () {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await openSessionsPage(page, 'multiHost');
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
		await openSessionsPage(page, 'multiHost&emptyEditorArea');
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

	test('Code fills the shared editor across themes without recreating it', async function () {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await openSessionsPage(page, 'multiHost');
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
		await openSessionsPage(page, 'multiHost&treeSearch');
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
		await expectCheckedTools('rgba(26, 26, 26, 0.18)');
		await setBackground('cool');
		await expectBackground('#ffffff');
		await expectCheckedTools('rgba(26, 26, 26, 0.18)');
		for (const theme of ['ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await setTheme(theme);
			if (theme === 'ash-dark') {
				await expect.poll(shellBackground).toBe('#0f0f0e');
				await expectCheckedTools('rgba(236, 236, 235, 0.13)');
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

	for (const locale of ['en', 'zh-CN']) test(`Edge-to-edge content tracks the sidebar through resizing and hiding (${locale})`, async function () {
		const { page } = browserTests;
		await openSessionsPage(page, `projectCreation&chatProject&locale=${locale}`);
		await page.locator('[data-action-id="sessions.open.projects"]').click();
		await page.locator('.ash-projects-view').getByRole('button', { name: 'Chat project', exact: true }).click();
		await expect(page.locator('[data-part="editor"] .ash-projects')).toBeVisible();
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
		for (const [theme, color] of [
			['ash-light', 'rgba(26, 26, 26, 0.14)'],
			['ash-dark', 'rgba(236, 236, 235, 0.14)'],
			['ash-high-contrast-dark', 'rgb(255, 255, 255)'],
			['ash-high-contrast-light', 'rgb(0, 0, 0)'],
		] as const) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await expect(sidebar).toHaveCSS('border-right-width', '0px');
			await expect(titlebar).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			for (const material of ['mica', 'sidebar-vibrancy', undefined]) {
				await page.evaluate(value => {
					if (value) document.documentElement.dataset.windowMaterial = value;
					else delete document.documentElement.dataset.windowMaterial;
				}, material);
				await expect(sidebar.locator('.ash-sessions-sidebar-footer')).toHaveCSS('border-top-color', color);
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
		await openSessionsPage(page, `locale=${locale}`);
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
		if (!chinese) { await expectActivityIconSize(navigation, 20, 7); }
		await expect.poll(async () => Math.round((await sessions.boundingBox())!.width)).toBe(Math.round(expanded.width));
	});

	for (const locale of ['en', 'zh-CN']) test(`Sessions icon roles stay independent of IDE defaults (${locale})`, async function () {
		const { page, context, info: testInfo } = browserTests;
		await openSessionsPage(page, `catalog&search&locale=${locale}`);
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

	test('Ash Light separates primary actions from descriptions in Chat and Code', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost&catalog&search&projectPicker&environmentSetup&locale=en');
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
});
