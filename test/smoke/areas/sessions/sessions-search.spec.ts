import { expect, test } from '../../../automation/test.js';
import { seedNativeChatShare } from './nativeChatShareFixture.js';

for (const locale of ['en', 'zh-CN'] as const) {
	test.describe(`Unified conversation search in ${locale}`, () => {
		test.use({ electronWindowMode: 'active', electronUserSettings: { 'workbench.locale': locale, 'sessions.activityBar.location': 'left' } });
		test(
			'finds native conversations through Search and preserves sidebar groups',
			{ tag: ['@electron-app-server'] },
			async ({ application, workbench, target, testWorkspace }, testInfo) => {
				const chat = await seedNativeChatShare(application, workbench, testWorkspace.directory);
				const page = await workbench.openAgentsWindow(target.kind, 'chat');
				const sidebar = page.locator('[data-part="sidebar"] .ash-chat-navigation-list');
				await expect(sidebar.locator(`[data-item="ash:${chat.sessionId}"] .ash-sessions-list-item`)).toBeVisible();
				await expect(sidebar.getByRole('searchbox')).toHaveCount(0);
				const recent = sidebar.locator('[data-section="recent"] > h3 button');
				await recent.click();
				await expect(recent).toHaveAttribute('aria-expanded', 'false');
				const search = page.locator('.ash-sessions-titlebar').getByRole('button', { name: locale === 'en' ? 'Global Search' : '全局搜索', exact: true });
				await search.click();
				const dialog = page.getByRole('dialog', { name: locale === 'en' ? 'Search' : '搜索', exact: true });
				await expect(dialog.locator('.ash-sessions-search-body > h2')).toHaveCount(0);
				await expect(dialog.locator('.ash-sessions-search-footer kbd')).toHaveText(['Esc', '↑', '↓', '↵']);
				for (const keycap of await dialog.locator('.ash-sessions-search-footer kbd').all()) {
					await expect(keycap).toHaveCSS('box-shadow', 'none');
					await expect(keycap).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
				}
				await dialog.getByRole('combobox').fill(chat.title);
				await expect(dialog.getByRole('option')).toHaveCount(1);
				await expect(dialog.getByRole('option')).toContainText(chat.title);
				const categories = dialog.getByRole('tablist', {
					name: locale === 'en' ? 'Search categories' : '搜索分类',
					exact: true,
				});
				await expect(categories).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
				for (const button of await categories.getByRole('tab').all()) {
					await expect(button).toHaveCSS('height', '28px');
					await expect(button).toHaveCSS('border-radius', '8px');
					await expect(button).toHaveCSS('font-size', '14px');
				}
				await categories.getByRole('tab', { name: locale === 'en' ? 'Sessions' : '会话', exact: true }).click();
				await expect(
					categories.getByRole('tab', { name: locale === 'en' ? 'Sessions' : '会话', exact: true }),
				).toHaveAttribute('aria-selected', 'true');
				await expect(dialog.getByRole('option')).toContainText(chat.title);
				await expect(recent).toHaveAttribute('aria-expanded', 'false');
				await categories.evaluate(element =>
					Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished)),
				);
				await testInfo.attach(`unified-conversation-search-${locale}`, {
					body: await page.screenshot(),
					contentType: 'image/png',
				});
				await page.keyboard.press('Escape');
				await expect(search).toBeFocused();
				await page.locator('[data-action-id="sessions.open.projects"] button').click();
				await expect(page.locator('.ash-native-chat-widget')).toBeHidden();
				await search.click();
				const input = dialog.getByRole('combobox');
				await input.fill(chat.title);
				await input.press('Enter');
				await expect(dialog).toBeHidden();
				await expect(page.locator('.ash-native-chat-widget')).toContainText(chat.reply);
				await expect(
					page
						.locator('.ash-native-chat-widget')
						.getByRole('textbox', { name: locale === 'en' ? 'Describe a task or ask a question' : '描述任务或提出问题', exact: true }),
				).toBeFocused();
				await expect(recent).toHaveAttribute('aria-expanded', 'false');
			},
		);
	});
}
