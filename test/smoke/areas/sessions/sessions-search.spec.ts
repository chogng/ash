import { randomUUID } from 'node:crypto';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { connectProfile } from './sessionProfileFixture.js';
import { expect, test } from '../../../automation/test.js';
import { seedNativeChatShare } from './nativeChatShareFixture.js';

for (const locale of ['en', 'zh-CN'] as const) {
	test.describe(`Unified conversation search in ${locale}`, () => {
		test.use({ electronWindowMode: 'active', electronUserSettings: { 'workbench.locale': locale } });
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
				const search = page.locator('[data-action-id="sessions.search"] button:visible');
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
				await expect(dialog.getByRole('option')).toHaveCount(0);
				await categories.getByRole('tab', { name: locale === 'en' ? 'Chats' : '聊天', exact: true }).click();
				await expect(
					categories.getByRole('tab', { name: locale === 'en' ? 'Chats' : '聊天', exact: true }),
				).toHaveAttribute('aria-selected', 'true');
				await expect(dialog.getByRole('option')).toContainText(chat.title);
				await expect(dialog.getByRole('option').locator('time')).toBeVisible();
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
				await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
				await expect(page.locator('.ash-native-chat-widget')).toBeHidden();
				await search.click();
				const input = dialog.getByRole('combobox');
				await input.fill(chat.request);
				await expect(dialog.getByRole('option')).toContainText(chat.title);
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

test('opens chats and Code sessions from the same project by project name', { tag: '@electron-app-server' }, async ({ application, workbench, target, testWorkspace }, testInfo) => {
	const { client, close } = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	const name = 'Atlas';
	try {
		const { project } = await client.request(APP_SERVER_METHODS['project/create'], {
			commandId: randomUUID(), projectId: randomUUID(), name, description: '', materials: [],
		});
		for (const kind of ['chat', 'code'] as const) {
			const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: randomUUID(), access: 'profile', title: kind === 'chat' ? 'Review search behavior' : 'Implement search filters',
				agent: { type: 'default' }, executionTarget: kind === 'chat' ? null : { type: 'local', root: testWorkspace.directory },
			});
			const { projectId } = project;
			const { project: current } = await client.request(APP_SERVER_METHODS['project/read'], { projectId });
			await client.request(APP_SERVER_METHODS['project/session/link'], {
				commandId: randomUUID(), projectId, expectedRevision: current.revision, sessionId: session.sessionId,
			});
		}
	} finally {
		await close();
	}

	const page = await workbench.openAgentsWindow(target.kind, 'chat');
	const dialog = page.locator('.ash-sessions-search-dialog');
	const input = dialog.getByRole('combobox');
	for (const [category, title, mode] of [['Sessions', 'Implement search filters', 'code'], ['Chats', 'Review search behavior', 'chat']]) {
		await page.locator('[data-action-id="sessions.search"] button:visible').click();
		await input.fill(name);
		await expect(dialog.getByRole('option').locator('time')).toHaveCount(2);
		await expect(dialog.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false');
		await expect(dialog.getByRole('status')).toBeHidden();
		await dialog.screenshot({ path: testInfo.outputPath('search-from-' + (mode === 'code' ? 'chat' : 'code') + '.png') });
		await dialog.getByRole('tab', { name: category, exact: true }).click();
		const option = dialog.getByRole('option');
		await expect(option).toHaveCount(1);
		await expect(option).toContainText(title + '· ' + name);
		await input.press('Enter');
		await expect(dialog).toBeHidden();
		await expect(page.locator('.ash-sessions-window')).toHaveAttribute('data-agent-window-mode', mode);
	}
});
