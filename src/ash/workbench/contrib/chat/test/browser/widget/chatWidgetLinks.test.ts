import { suite, test } from 'mocha';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../../../../test/unit/browser/context.js';
import type { } from '../../../../../../../../test/fixtures/browser/chatTranscript.page.js';

suite('Chat widget external links', () => {
	const browserTests = useBrowserTests();
	for (const external of [false, true]) {
		test(`Chat host receives a rendered ${external ? 'portable' : 'native'} web link`, async () => {
			const { page } = browserTests;
			await page.goto('/chatTranscript.html?recordChatLinks&hostWebLinks');
			await page.evaluate(external => {
				const chat = window.ashChatTranscriptIntegration;
				chat.showChatApp();
				chat.appendChatItem({
					id: 'host-link', type: 'agentMessage', text: '[Read page](https://example.test/chat)', transient: false,
					...(external ? { markdown: { supportHtml: false, linkPolicy: 'external' as const } } : {}),
				});
			}, external);
			const link = page.locator('#app-chat [data-item-id="host-link"]').getByRole('link', { name: 'Read page', exact: true });
			await link.focus();
			await link.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.openedAppLinks())).toEqual([
				{ uri: 'https://example.test/chat', options: { inChat: true } },
			]);
		});
	}

	test('native Chat opens inline and provider citations without granting command links', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?sessions&workbench&recordChatLinks');
		await page.evaluate(() => {
			const chat = window.ashChatTranscriptIntegration;
			chat.showChatApp(false, true);
			chat.appendChatItem({
				id: 'answer', type: 'agentMessage', transient: false,
				text: '[Announcement](https://example.test/announcement) [Ignored](command:untrusted)',
				citations: [{ type: 'web', title: 'Release notes', url: 'https://example.test/notes' }],
			});
		});
		const answer = page.locator('#app-chat [data-item-id="answer"]');
		await answer.getByRole('link', { name: 'Announcement' }).press('Enter');
		const command = answer.locator('a[href^="command:"]');
		if (await command.count()) await command.click();
		await answer.locator('.ash-chat-response-sources button').click();
		await page.getByRole('link', { name: /Release notes/ }).click();
		const options = { openExternal: true, fromUserGesture: true, allowCommands: false, allowContributedOpeners: true, sourceWindowId: 1 };
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.openedAppLinks())).toEqual([
			{ uri: 'https://example.test/announcement', options },
			{ uri: 'https://example.test/notes', options },
		]);
	});

	test('a rendered conversation link preserves its source window through the shared opener', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?recordChatLinks');
		await page.evaluate(() => {
			const chat = window.ashChatTranscriptIntegration;
			chat.showChatApp();
			chat.appendChatItem({ id: 'preview-link', type: 'agentMessage', text: '[Preview](https://example.test/preview)', transient: false });
		});
		await page.locator('#app-chat [data-item-id="preview-link"]').getByRole('link', { name: 'Preview', exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.openedAppLinks())).toEqual([{
			uri: 'https://example.test/preview',
			options: { openExternal: true, fromUserGesture: true, allowContributedOpeners: true, sourceWindowId: 1 },
		}]);
	});
});
