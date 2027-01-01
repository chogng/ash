import { expect, type Locator } from '@playwright/test';
import { suite, test, setup } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';
import { expectActivityIconSize, expectMenuSurface } from '../../../../test/browser/sessionsLayoutAssertions.js';
import { sessionsSettingsCloseButton, sessionsSettingsNavigation } from '../../../../../../../test/automation/sessionsSettings.js';
import { Editor } from '../../../../../../../test/automation/editor.js';
import { QuickAccess } from '../../../../../../../test/automation/quickaccess.js';
import { expectIconLayout } from '../../../../../../../test/unit/browser/iconAlignment.js';
import { productLanguagePackCatalogs } from '../../../../../workbench/services/localization/common/localizationCatalogs.js';

suite('Sessions settings', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	test('notification settings expose a single scheduled task mode in Chinese', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'locale=zh-CN');
		await page.getByRole('button', { name: '账户', exact: true }).click();
		await page.getByRole('menuitem', { name: '设置', exact: true }).click();
		const settings = page.getByRole('region', { name: '设置', exact: true });
		const navigation = sessionsSettingsNavigation(settings);
		const notifications = navigation.getByRole('group', { name: '基础' }).getByRole('button', { name: '通知', exact: true });
		await notifications.click();
		await expect(notifications.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'bell');
		await expect(settings.getByRole('heading', { name: '通知', exact: true, level: 1 })).toBeVisible();
		const labels = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!.bundles.ash!;
		const item = settings.locator('[data-settings-item-id^="sessions.automations."]');
		await expect(item).toHaveCount(1);
		const scheduled = item.getByRole('combobox', { name: labels['automations.notifications'], exact: true });
		await expect(scheduled).toHaveText(labels['automations.notifyNeedsInput']);
		await scheduled.click();
		await expect(page.getByRole('option')).toHaveText([labels['automations.notifyNeedsInput'], labels['automations.notifyAlways'], labels['automations.notifyNever']]);
		await page.getByRole('option', { name: labels['automations.notifyNever'], exact: true }).click();
		await expect(scheduled).toHaveText(labels['automations.notifyNever']);
		await expect(settings.locator('[data-configuration-key="chat.notifyWindowOnConfirmation"]')).toHaveCount(0);
		await expect(settings.locator('[data-configuration-key="chat.notifyWindowOnResponseReceived"]')).toHaveCount(0);
		await expect(settings.locator('[data-configuration-key="sessions.showApplicationBadge"]')).toHaveCount(0);

		await navigation.getByRole('button', { name: '桌面应用', exact: true }).click();
		await expect(scheduled).toHaveCount(0);
		await notifications.click();
		await expect(scheduled).toHaveText(labels['automations.notifyNever']);
		await navigation.getByRole('searchbox').fill('@id:sessions.automations.notifications');
		await expect(scheduled).toHaveText(labels['automations.notifyNever']);
		await scheduled.click();
		await page.getByRole('option', { name: labels['automations.notifyAlways'], exact: true }).click();
		await expect(scheduled).toHaveText(labels['automations.notifyAlways']);
	});

	test('Desktop app and Settings search share the chat drag-out preference', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost&sessionMode=chat');
		await page.keyboard.press('ControlOrMeta+,');
		const settings = page.getByRole('region', { name: 'Settings', exact: true });
		const navigation = sessionsSettingsNavigation(settings);
		await navigation.getByRole('button', { name: 'Desktop app', exact: true }).click();
		const toggle = settings.getByRole('switch', { name: 'Drag chats to new windows', exact: true });
		await expect(toggle).toBeChecked();
		await toggle.press('Space');
		await expect(toggle).not.toBeChecked();
		await navigation.getByRole('searchbox').fill('@id:workbench.editor.dragToOpenWindow');
		await expect(toggle).not.toBeChecked();
		await page.keyboard.press('Escape');
		await expect(toggle).not.toBeChecked();
		await page.keyboard.press('Escape');
		await expect(settings).toHaveCount(0);
		const row = page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true });
		await row.hover();
		await page.mouse.down();
		await page.mouse.move(-150, 200, { steps: 8 });
		await page.keyboard.down('Alt');
		const [popup] = await Promise.all([page.waitForEvent('popup', { timeout: 5000 }), page.mouse.up()]);
		await page.keyboard.up('Alt');
		await expect(popup.locator('.ash-chat-window-editor:visible .ash-native-chat:visible')).toBeVisible();
		await popup.close();
	});

	test('language changes in place keep the Chat draft and update sidebar actions', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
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

	test('Settings opens and closes with interruptible motion and honors the system motion preference', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const accounts = page.getByRole('button', { name: 'Accounts', exact: true });
		const dialog = page.locator('dialog.ash-modal-editor');
		const profile = dialog.getByRole('heading', { name: 'Profile', level: 1, exact: true });
		const settings = page.locator('.ash-sessions-settings');
		const motion = () => dialog.evaluate(element => {
			const style = getComputedStyle(element);
			const transform = new DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform);
			return {
				opacity: Number(style.opacity),
				backdrop: Number(getComputedStyle(element, '::backdrop').opacity),
				scale: transform.a, offsetY: transform.f,
			};
		});
		await accounts.focus();
		for (const reducedMotion of ['no-preference', 'reduce'] as const) {
			await page.emulateMedia({ reducedMotion });
			const reduced = reducedMotion === 'reduce';
			await expect(page.locator('.ash-sessions-window')).toHaveClass(reduced ? /ash-reduce-motion/ : /ash-enable-motion/);
			// Pause both directions at their midpoints before the test driver can miss them.
			const opening = await dialog.evaluateHandle(element => {
				const state = { firstFocus: null as EventTarget | null };
				element.addEventListener('focusin', event => { state.firstFocus = event.target; }, { once: true });
				const observer = new MutationObserver(() => {
					if (!element.hasAttribute('open')) observer.disconnect();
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
			const state = await motion();
			if (reduced) {
				expect(state).toEqual({ opacity: 1, backdrop: 1, scale: 1, offsetY: 0 });
			} else {
				for (const opacity of [state.opacity, state.backdrop]) {
					expect(opacity).toBeGreaterThan(0);
					expect(opacity).toBeLessThan(1);
				}
				expect(state.scale).toBeLessThan(1);
				expect(state.offsetY).toBeGreaterThan(0);
			}
			await page.keyboard.press('Escape');
			await expect(accounts).toBeFocused();
			if (!reduced) {
				const closing = await motion();
				expect(closing.opacity).toBeGreaterThan(0);
				expect(closing.opacity).toBeLessThan(state.opacity);
				expect(closing.backdrop).toBeGreaterThan(0);
				expect(closing.backdrop).toBeLessThan(state.backdrop);
				expect(closing.scale).toBeLessThan(state.scale);
				expect(closing.offsetY).toBeGreaterThan(state.offsetY);
				await expect(dialog).toHaveJSProperty('inert', true);
				await expect(settings).toBeVisible();

				// Reopening cancels the pending teardown without losing the new pane or its focus.
				await page.keyboard.press('ControlOrMeta+,');
				await expect(profile).toBeFocused();
				await expect(settings).toHaveCount(1);
				await sessionsSettingsCloseButton(settings).click();
			}
			await expect(dialog).toBeHidden();
			await expect(settings).toHaveCount(0);
			await expect(accounts).toBeFocused();
		}
	});

	suite('Sessions settings components', () => {
		setup(async function () {
			const { page } = browserTests;
			await openSessionsPage(page, 'catalog');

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

		test('settings search centers the no-results message and preserves the query until Escape', async () => {
			const { page } = browserTests;
			const settings = page.locator('.ash-sessions-settings');
			const search = sessionsSettingsNavigation(settings).getByRole('searchbox');
			const empty = settings.getByText('No settings found.');
			await search.fill('unmatched-setting');
			await expect(empty).toBeVisible();
			// The trailing edge edits the query like the rest of the field.
			const field = (await search.boundingBox())!;
			await search.click({ position: { x: field.width - field.height / 2, y: field.height / 2 } });
			await expect(search).toHaveValue('unmatched-setting');
			for (const width of [1240, 540]) {
				await page.setViewportSize({ width, height: 850 });
				const pane = (await settings.locator('.ash-sessions-settings-page').boundingBox())!;
				const message = (await empty.boundingBox())!;
				expect(message.x + message.width / 2).toBeCloseTo(pane.x + pane.width / 2, 0);
				expect(message.y + message.height / 2).toBeCloseTo(pane.y + pane.height / 2, 0);
			}
			await search.press('Escape');
			await expect(search).toHaveValue('');
			await expect(empty).toBeHidden();
			await expect(settings.getByRole('heading', { name: 'Profile', level: 1 })).toBeVisible();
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
			const meetings = basics.getByRole('button', { name: 'Meetings', exact: true });
			await expect(meetings).toBeFocused();
			await meetings.press('ArrowDown');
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
				['Basics', ['Appearance', 'Voice', 'Meetings']],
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
			await expectActivityIconSize(activityNavigation, 20, 7);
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
		await openSessionsPage(page, 'homeEffect&profileUsage&catalog&locale=zh-CN');
		const canvas = page.locator('.ash-sessions-chat-slot.active > .ash-mod-home-effect > .ash-mod-home-canvas');
		const dialog = page.getByRole('dialog', { name: '设置', exact: true });
		const settings = dialog.getByRole('region', { name: '设置', exact: true });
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
			await openSessionsPage(page, 'multiHost&catalog');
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

	for (const locale of ['en', 'zh-CN']) test(`Sessions Appearance applies the motion preference immediately (${locale})`, async () => {
		const { page } = browserTests;
		const chinese = locale === 'zh-CN';
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await openSessionsPage(page, `catalog&locale=${locale}`);
		await page.getByRole('button', { name: chinese ? '账户' : 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: chinese ? '设置' : 'Settings', exact: true }).click();
		const settings = page.locator('.ash-sessions-settings');
		const navigation = sessionsSettingsNavigation(settings);
		await navigation.getByRole('button', { name: chinese ? '外观' : 'Appearance', exact: true }).click();
		const motion = settings.getByRole('combobox', { name: chinese ? '动效' : 'Motion', exact: true });
		const root = page.locator('.ash-sessions-window');
		const searchField = navigation.locator('.ash-sessions-settings-search > .ash-input-box-search');
		await expect(motion).toHaveText(chinese ? '跟随系统' : 'System');
		await expect(searchField).toHaveCSS('transition-property', 'box-shadow');
		await motion.click();
		await page.getByRole('option', { name: chinese ? '减少' : 'Reduced', exact: true }).click();
		await expect(root).toHaveClass(/ash-reduce-motion/);
		await expect(searchField).not.toHaveCSS('transition-property', 'box-shadow');
		const duration = await motion.evaluate(element => parseFloat(getComputedStyle(element).transitionDuration));
		expect(duration).toBeCloseTo(0.00001, 7);
		await navigation.getByRole('button', { name: chinese ? '桌面应用' : 'Desktop app', exact: true }).click();
		await navigation.getByRole('searchbox').fill('@id:sessions.reduceMotion');
		await expect(motion).toHaveText(chinese ? '减少' : 'Reduced');
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await motion.click();
		await page.getByRole('option', { name: chinese ? '完整' : 'Full', exact: true }).click();
		await expect(root).toHaveClass(/ash-enable-motion/);
		await expect(searchField).toHaveCSS('transition-property', 'box-shadow');
		await motion.click();
		await page.getByRole('option', { name: chinese ? '跟随系统' : 'System', exact: true }).click();
		await expect(root).toHaveClass(/ash-reduce-motion/);
		await expect(searchField).not.toHaveCSS('transition-property', 'box-shadow');
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await expect(root).toHaveClass(/ash-enable-motion/);
		await expect(searchField).toHaveCSS('transition-property', 'box-shadow');
	});

	for (const locale of ['en', 'zh-CN']) test(`Sessions Appearance switches theme presets with an icon segmented control (${locale})`, async () => {
		const { page, info: testInfo } = browserTests;
		const chinese = locale === 'zh-CN';
		await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
		await page.setViewportSize({ width: 1440, height: 900 });
		await openSessionsPage(page, `catalog&locale=${locale}`);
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

	for (const locale of ['en', 'zh-CN']) test(`Sessions Appearance previews chat content width and saves on blur (${locale})`, async () => {
		const { page, info: testInfo } = browserTests;
		const chinese = locale === 'zh-CN';
		await page.setViewportSize({ width: 1440, height: 900 });
		await openSessionsPage(page, `catalog&multiHost&locale=${locale}`);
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
		await openSessionsPage(page, `catalog&locale=${locale}`);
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
		await openSessionsPage(page, 'projectCreation&projectSidebarTree&pinnedProject=g-p-research&locale=zh-CN');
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
		await openSessionsPage(page, `catalog&search&multiHost&sessionMode=chat&pinnedProject=search-project&locale=${locale}`);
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
		const projectToolbar = page.locator('[data-part="customview"] .ash-projects-view .ash-catalog-header').getByRole('toolbar', { name: chinese ? '项目操作' : 'Project actions', exact: true });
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
