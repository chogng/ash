import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import type { } from '../../../../../../../test/fixtures/browser/sessions.page.js';

suite('Side Chat', () => {
	const browser = useBrowserTests();

	test('the clear command replaces the active grid slot on its host without advancing Inbox during archive', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sideChatHostSwitch&inbox');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.getByRole('button', { name: /^Inbox/ }).click();
		const inbox = page.getByRole('dialog', { name: 'Inbox', exact: true });
		await expect(inbox.getByRole('button', { name: /Task from Host A/ })).toBeVisible();
		await inbox.getByRole('button', { name: /Task from Host B/ }).click();
		const active = page.locator('.ash-sessions-chat-slot.active');
		await expect(active.locator('.ash-chat-input-model-action')).toHaveText('Host B model');
		const input = active.locator('.ash-chat-input-editor').getByRole('textbox');
		await input.focus();
		await page.keyboard.insertText('/clear');
		await expect(active.locator('.ash-chat-input-editor .view-lines')).toContainText('/clear');
		await input.press('Escape');
		const archive = await page.evaluateHandle(() => window.ashSessionsIntegration.multiHost!.pauseNextArchive());
		try {
			await input.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls.filter(call => call.method === 'archive')))
				.toEqual([{ host: 'Host B', method: 'archive', sessionId: 'same', threadId: 'same' }]);
			// Inbox advances on the next animation frame after a reply is accepted.
			await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
			await expect(active.locator('.ash-chat-input-model-action')).toHaveText('Host B model');
			await expect(page.locator('.ash-inbox-advance')).toHaveCount(0);
		} finally {
			await archive.evaluate(gate => gate.resume());
			await archive.dispose();
		}
		await expect(active.locator('.ash-chat[data-untitled-session-id]')).toBeVisible();
		await expect(input).toBeFocused();
		expect(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.activeProvider())).toBe('Host B');
		await expect(page.locator('.ash-inbox-advance')).toHaveCount(0);
		expect(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions)).toEqual([]);
		expect(await page.evaluate(() => window.ashSessionsIntegration.errors)).toEqual([]);
	});

	async function openDetachedChat() {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sideChatHostSwitch');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host B'));
		const row = page.locator('.ash-sessions-list:visible').getByRole('treeitem', { name: 'Task from Host B', exact: true });
		await row.locator('.ash-sessions-list-item').click({ button: 'right' });
		const move = page.getByRole('menuitem', { name: 'Move to new window', exact: true });
		await expect(move).toBeVisible();
		const [popup] = await Promise.all([
			page.waitForEvent('popup'),
			move.click(),
		]);
		const chat = popup.locator('.ash-chat-window-editor:visible .ash-chat:visible');
		await expect(chat.locator('.ash-chat-input-model-action')).toHaveText('Host B model');
		return { popup, chat };
	}

	test('the detached window owns its resizable chat picker and returns focus to its toolbar', async () => {
		const { page } = browser;
		const { popup } = await openDetachedChat();
		await popup.setViewportSize({ width: 980, height: 680 });
		const trigger = popup.getByRole('button', { name: 'Open Chat in This Window', exact: true });
		await trigger.click();
		const name = 'Resize Quick Input from the right';
		const edge = popup.getByRole('separator', { name });
		await expect(edge).toBeVisible();
		await expect(page.getByRole('separator', { name })).toHaveCount(0);
		const width = Number(await edge.getAttribute('aria-valuenow'));
		await edge.press('ArrowLeft');
		await expect(edge).toHaveAttribute('aria-valuenow', String(width - 20));
		await edge.press('Escape');
		await expect(edge).toHaveCount(0);
		await expect(trigger).toBeFocused();
		await trigger.click();
		await expect(edge).toHaveAttribute('aria-valuenow', String(width - 20));
		await edge.press('Enter');
		await expect(edge).toHaveAttribute('aria-valuenow', String(width));
		await popup.close();
		await expect(page.getByRole('separator', { name })).toHaveCount(0);
		expect(await page.evaluate(() => window.ashSessionsIntegration.errors)).toEqual([]);
	});

	test('the clear command keeps the replacement focused in the detached Code window', async () => {
		const { page } = browser;
		const { popup, chat } = await openDetachedChat();
		const input = chat.locator('.ash-chat-input-editor').getByRole('textbox');
		await input.focus();
		await popup.keyboard.insertText('/clear');
		await expect(chat.locator('.ash-chat-input-editor .view-lines')).toContainText('/clear');
		await input.press('Escape');
		await input.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls.filter(call => call.method === 'archive')))
			.toEqual([{ host: 'Host B', method: 'archive', sessionId: 'same', threadId: 'same' }]);
		await expect(chat).toHaveAttribute('data-untitled-session-id', /.+/);
		await expect(chat.locator('.ash-chat-input-model-action')).toHaveText('Host B model');
		await expect(input).toBeFocused();
		expect(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions)).toEqual([]);
		expect(await page.evaluate(() => window.ashSessionsIntegration.errors)).toEqual([]);
		await popup.close();
	});

	test('the clear command replaces only its Side Chat tab on the originating host', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sideChatHostSwitch');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(async () => {
			const fixture = window.ashSessionsIntegration.multiHost!;
			await fixture.open('Host A');
			await fixture.openSideChat();
		});
		const side = page.locator('.ash-session-side-chat-editor');
		await side.getByRole('button', { name: 'Run on: Host A' }).press('ArrowDown');
		await page.locator('.ash-sessions-environment-menu').getByRole('menuitemradio', { name: 'Host B' }).press('Enter');
		const input = side.locator('.ash-chat-input-editor').getByRole('textbox');
		await expect(side.locator('.ash-chat-input-model-action')).toHaveText('Host B model');
		await input.focus();
		await page.keyboard.insertText('Review this change');
		await input.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions.length)).toBe(1);
		await input.focus();
		await page.keyboard.insertText('/clear');
		await expect(side.locator('.ash-chat-input-editor .view-lines')).toContainText('/clear');
		await input.press('Escape');
		await input.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls.filter(call => call.method === 'archive')))
			.toEqual([{ host: 'Host B', method: 'archive', sessionId: 'same', threadId: 'same' }]);
		await expect(side).toHaveCount(1);
		await expect(side.getByRole('button', { name: 'Run on: Host B' })).toBeVisible();
		await expect(side.locator('.ash-chat-input-editor .view-lines')).not.toContainText('/clear');
		await expect(input).toBeFocused();
		await expect(page.locator('.ash-sessions-chat-slot.active .ash-chat-input-model-action')).toHaveText('Host A model');
		expect(await page.evaluate(() => window.ashSessionsIntegration.errors)).toEqual([]);
		expect(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions.length)).toBe(1);
	});

	test('switches the model and Skill catalogs with the draft host and keeps unsent input', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sideChatHostSwitch');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(async () => {
			const fixture = window.ashSessionsIntegration.multiHost!;
			await fixture.open('Host A');
			await fixture.openSideChat();
		});
		const chat = page.locator('.ash-session-side-chat-editor');
		const input = chat.locator('.ash-chat-input-editor').getByRole('textbox');
		const model = chat.locator('.ash-chat-input-model-action');
		await expect(model).toHaveText('Host A model');
		await input.focus();
		await page.keyboard.insertText('Review $host-a-skill');
		await input.evaluate(element => {
			const transfer = new DataTransfer();
			transfer.items.add(new File(['original contents'], 'draft.txt', { type: 'text/plain' }));
			element.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
		});
		await expect(chat.locator('.ash-chat-code-reference')).toHaveText('draft.txt');

		await chat.getByRole('button', { name: 'Run on: Host A' }).press('ArrowDown');
		await page.locator('.ash-sessions-environment-menu').getByRole('menuitemradio', { name: 'Host B' }).press('Enter');
		await expect(chat.getByRole('button', { name: 'Run on: Host B' })).toBeVisible();
		await expect(input).toBeFocused();
		await expect(chat.locator('.ash-chat-input-editor .view-lines')).toContainText('Review $host-a-skill');
		await expect(chat.locator('.ash-chat-code-reference')).toHaveText('draft.txt');
		await expect(model).toHaveText('Host B model');
		await model.press('ArrowDown');
		const picker = page.getByRole('dialog', { name: 'Choose a chat model' });
		await expect(picker.getByRole('menuitemradio', { name: 'Host A model' })).toHaveCount(0);
		await picker.getByRole('menuitemradio', { name: 'Host B alternative' }).press('Enter');
		await expect(model).toHaveText('Host B alternative');
		await page.waitForFunction(() => performance.getEntriesByName('code/didCreateWorkbenchContribution/4/workbench.contrib.agentHostInputCompletions').length > 0);
		await input.press('End');
		await input.pressSequentially(' $');
		const skillOption = (name: string) => page.getByRole('option').filter({
			has: page.locator('.stanza-editor-completion-label', { hasText: name }),
		});
		await expect(skillOption('$host-b-skill')).toBeVisible();
		await expect(skillOption('$host-a-skill')).toHaveCount(0);
		await expect(skillOption('$host-b-skill')).toHaveAttribute('aria-selected', 'false');
		await input.press('ArrowDown');
		await input.press('Enter');
		await expect(chat.locator('.ash-chat-input-editor .view-lines')).toContainText('$host-b-skill');
		await input.press('Enter');

		await expect.poll(() => page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions)).toMatchObject([{
			host: 'Host B',
			text: expect.stringContaining('Review $host-a-skill'),
			model: { provider: 'fixture', model: 'Host B alternative' },
			skills: [{ id: { source: 'Host B', name: 'host-b-skill' } }],
			contexts: [{ name: 'draft.txt', content: 'original contents' }],
		}]);
	});
});
