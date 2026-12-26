import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import type { } from '../../../../../../../test/fixtures/browser/sessions.page.js';

suite('New Parallel Task in Current Session', () => {
	const browser = useBrowserTests();

	test('opens an unsent child draft and forks only when the first message is sent', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&nestedDraft&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(async () => {
			const fixture = window.ashSessionsIntegration.multiHost!;
			await fixture.open('Host A');
			await fixture.newChatInSession();
		});
		const active = page.locator('.ash-sessions-chat-slot.active');
		await expect(active.getByText('并行任务会沿用当前会话的 Agent、代码和历史记录。')).toBeVisible();
		await expect(active.locator('.ash-chat-input-agent-action')).toHaveCount(0);
		const draftRow = page.getByRole('treeitem', { name: '新并行任务（草稿）', exact: true });
		await expect(draftRow).toBeVisible();
		await expect(draftRow).toHaveAttribute('aria-level', '3');
		const relevantCalls = () => page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls.filter(call => call.method === 'fork' || call.method === 'send'));
		expect(await relevantCalls()).toEqual([]);
		const editor = active.locator('.ash-chat-input-editor .stanza-editor');
		await editor.getByRole('textbox').focus();
		await page.keyboard.insertText('Write a follow-up test');
		await page.screenshot({ path: browser.info.outputPath('new-chat-in-session.png') });
		const draftEditor = await editor.elementHandle();
		try {
			await page.keyboard.press('Enter');
			await expect.poll(relevantCalls).toEqual([
				{ host: 'Host A', method: 'fork', sessionId: 'same', threadId: 'same' },
				{ host: 'Host A', method: 'send', sessionId: 'same', threadId: 'side' },
			]);
			expect(await editor.evaluate((element, original) => element === original, draftEditor)).toBe(true);
		} finally { await draftEditor?.dispose(); }
		await expect(page.locator('.ash-sessions-chat-slot:visible')).toHaveCount(2);
		const chatRow = page.getByRole('treeitem', { name: '新并行任务', exact: true });
		await expect(chatRow).toHaveAttribute('aria-level', '3');
		await expect(chatRow.getByRole('button', { name: '新并行任务', exact: true })).toHaveAttribute('aria-current', 'page');
	});

	test('forks the source conversation after restoring an older draft with a different Agent', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&nestedDraft');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(async () => {
			const fixture = window.ashSessionsIntegration.multiHost!;
			await fixture.open('Host B');
			await fixture.newChatInSession();
		});
		const active = page.locator('.ash-sessions-chat-slot.active');
		const input = active.locator('.ash-chat-input-editor').getByRole('textbox');
		await input.focus();
		await page.keyboard.insertText('Resume this draft');
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.saveLegacyNestedDraft());
		await page.reload();
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await expect(active.locator('.ash-chat-input-editor .view-lines')).toHaveText('Resume this draft');
		await input.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls.filter(call => call.method === 'fork' || call.method === 'send'))).toEqual([
			{ host: 'Host B', method: 'fork', sessionId: 'same', threadId: 'same' },
			{ host: 'Host B', method: 'send', sessionId: 'same', threadId: 'side' },
		]);
	});
});
