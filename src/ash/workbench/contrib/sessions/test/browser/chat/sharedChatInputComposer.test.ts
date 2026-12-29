import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../../test/unit/browser/context.js';
import type { } from '../../../../../../../../test/fixtures/browser/sessions.page.js';

suite('Shared chat input composer', () => {
	const browser = useBrowserTests();

	async function openComposer(host: 'Chat' | 'Compact Chat' | 'Code') {
		const { page } = browser;
		await page.goto(host === 'Compact Chat' ? '/sessions.html?catalog&search&compactChat' : '/sessions.html?catalog');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		if (host === 'Code') await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('[data-action-id="sessions.newSession"] button').click();
		const stack = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-stack');
		const card = stack.locator('.ash-sessions-chat-input-card');
		return { page, stack, card, editor: card.getByRole('textbox') };
	}

	for (const host of ['Chat', 'Compact Chat', 'Code'] as const) {
		test(`${host} starts with two lines and moves focus between the editor and its controls`, async () => {
			const { page, stack, card, editor } = await openComposer(host);
			await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
			const attach = card.getByRole('button', { name: 'Add context', exact: true });
			await editor.focus();
			await expect.poll(() => card.locator('.ash-chat-input-editor').evaluate(element =>
				element.getBoundingClientRect().height / parseFloat(getComputedStyle(element.querySelector('.stanza-editor')!).lineHeight)
			)).toBe(2);
			await expect(stack).toContainClass('ash-chat-input-stack-input-focused');
			await expect(card).toHaveCSS('outline-width', '2px');
			await editor.press('Tab');
			await expect(attach).toBeFocused();
			await expect(stack).not.toContainClass('ash-chat-input-stack-input-focused');
			await expect(card).toHaveCSS('outline-style', 'none');
			await attach.press('Shift+Tab');
			await expect(editor).toBeFocused();
			await expect(card).toHaveCSS('outline-width', '2px');
		});

		test(`${host} can reopen slash completions from the keyboard`, async () => {
			const { page, editor } = await openComposer(host);
			const suggestions = page.locator('.stanza-editor-completion.visible');
			await editor.press('/');
			await expect(suggestions).toBeVisible();
			await editor.press('Escape');
			await expect(suggestions).toBeHidden();
			await editor.press('Control+Space');
			await expect(suggestions).toBeVisible();
			await expect(editor).toBeFocused();
		});
	}
});
