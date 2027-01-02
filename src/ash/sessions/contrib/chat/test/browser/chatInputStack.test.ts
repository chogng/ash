import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { QuickAccess } from '../../../../../../../test/automation/quickaccess.js';
import { chatCreationKinds } from '../../../../../workbench/services/sessions/common/session.js';
import type { } from '../../../github/test/browser/fixtures/sessionGitHub.page.js';

suite('Sessions input stack browser layout', () => {
	const browserTests = useBrowserTests();

	async function openComposer(mode: 'Chat' | 'Code') {
		const { page } = browserTests;
		await page.goto('/sessions.html?catalog');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		if (mode === 'Code') await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: mode === 'Chat' ? 'New Chat' : 'New Session', exact: true }).click();
		return page.locator('.ash-sessions-chat-slot.active .ash-chat-input-container');
	}

	for (const mode of ['Chat', 'Code'] as const) test(`${mode} keeps the microphone in place between Voice and Send when typing`, async () => {
		const { page } = browserTests;
		const form = await openComposer(mode);
		const editor = form.getByRole('textbox');
		const model = form.locator('.ash-chat-input-model-action');
		const mic = form.getByRole('button', { name: 'Dictate message', exact: true });
		const voice = form.getByRole('button', { name: 'Voice chat', exact: true });
		const send = form.locator('.ash-chat-input-send-action');
		await editor.focus();
		await page.keyboard.insertText(' ');
		await expect(model).toBeVisible();
		await expect(voice).toBeVisible();
		await expect(send).toHaveCount(0);
		const emptyMic = await mic.boundingBox();
		const emptyVoice = await voice.boundingBox();
		expect(emptyMic!.x + emptyMic!.width).toBeLessThanOrEqual(emptyVoice!.x);
		const changes = await form.evaluateHandle(element => {
			let sends = 0;
			const label = element.querySelector('.ash-chat-input-model-action .ash-chat-input-picker-label')!.firstChild!;
			const observer = new MutationObserver(records => {
				for (const record of records) {
					for (const node of record.addedNodes) {
						if (node instanceof HTMLElement && node.dataset.actionId === 'ash.chat.input.send') sends++;
					}
				}
			});
			observer.observe(element, { childList: true, subtree: true });
			return () => {
				observer.disconnect();
				return { sends, retainedModelLabel: label.isConnected };
			};
		});
		await page.keyboard.insertText('1');
		await expect(editor).toBeFocused();
		await expect(send).toHaveAccessibleName('Send');
		expect(await changes.evaluate(read => read())).toEqual({ sends: 1, retainedModelLabel: true });
		await changes.dispose();
		await expect(send.locator('[data-ash-icon-id="arrow-up"]')).toBeVisible();
		await expect(send).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(voice).toBeVisible();
		const [micBox, voiceBox, sendBox] = await Promise.all([mic, voice, send].map(control => control.boundingBox()));
		expect(micBox!.x).toBe(emptyMic!.x);
		expect(voiceBox!.x + voiceBox!.width).toBeLessThanOrEqual(micBox!.x);
		expect(sendBox!.x).toBe(emptyVoice!.x);
		expect(sendBox!.y).toBe(voiceBox!.y);
		expect(sendBox!.width).toBe(sendBox!.height);
		await editor.press('Backspace');
		await expect(send).toHaveCount(0);
		expect(await voice.boundingBox()).toEqual(emptyVoice);
	});

	for (const mode of ['Chat', 'Code'] as const) test(`${mode} keeps Voice and the microphone in place when Send becomes Stop and accepts follow-ups`, async () => {
		const { page } = browserTests;
		await page.goto(`/chatInput.html?inlineCode&compact&agentScreenshot&voiceInput&dictation&sideChat${mode === 'Chat' ? '&replyChat' : '&codeMenu'}`);
		await page.evaluate(() => {
			window.ashChatInputIntegration.showModels();
			window.ashChatInputIntegration.setRunning(false);
		});
		const form = page.locator('.ash-chat-input-container');
		const editor = form.getByRole('textbox');
		const voice = form.getByRole('button', { name: 'Voice chat', exact: true });
		const mic = form.getByRole('button', { name: 'Dictate message', exact: true });
		const send = form.getByRole('button', { name: 'Send', exact: true });
		const stop = form.getByRole('button', { name: 'Stop task', exact: true });
		const events = () => page.evaluate(() => window.ashChatInputIntegration.queueState());
		await editor.pressSequentially('First message');
		const [voiceBox, micBox, sendBox] = await Promise.all([voice, mic, send].map(button => button.boundingBox()));
		await send.click();
		const first = { kind: 'send', text: 'First message' };
		await expect.poll(events).toEqual([first]);
		await page.evaluate(() => window.ashChatInputIntegration.setRunning(true));
		await expect(stop).toBeEnabled();
		await expect(send).toHaveCount(0);
		await expect(voice).toBeEnabled();
		await expect(mic).toBeEnabled();
		expect((await voice.boundingBox())!.x).toBe(voiceBox!.x);
		expect((await mic.boundingBox())!.x).toBe(micBox!.x);
		expect((await stop.boundingBox())!.x).toBe(sendBox!.x);
		await editor.pressSequentially('Follow up');
		const picker = form.getByRole('group', { name: 'Send a Follow-up Message' });
		const followUpButton = picker.getByRole('button');
		await expect(followUpButton).toHaveCount(1);
		await expect(followUpButton.locator('[data-ash-icon-id="arrow-up"]')).toBeVisible();
		await expect(stop).toHaveCount(0);
		await expect(voice).toBeEnabled();
		await expect(mic).toBeEnabled();
		expect((await voice.boundingBox())!.x).toBe(voiceBox!.x);
		expect((await mic.boundingBox())!.x).toBe(micBox!.x);
		expect((await followUpButton.boundingBox())!.x).toBe(sendBox!.x);
		await followUpButton.click({ button: 'right' });
		const menu = page.locator('.ash-action-widget');
		const queue = menu.getByRole(mode === 'Code' ? 'menuitemradio' : 'menuitem', { name: 'Add to Queue', exact: true });
		await expect(queue).toHaveAccessibleDescription('Send after the current task finishes without interrupting it.');
		if (mode === 'Code') {
			const checks = menu.locator('.ash-menu-trailing-check');
			await expect(checks).toHaveCount(2);
			const shortcuts = menu.locator('.ash-menu-keybinding');
			await expect(shortcuts).toHaveCount(2);
			await menu.evaluate(async element => {
				await Promise.all(element.getAnimations().map(animation => animation.finished));
			});
			const edges = await shortcuts.evaluateAll(labels => labels.map(label => label.getBoundingClientRect().right));
			expect(edges[0]).toBeCloseTo(edges[1]!);
			for (const row of await menu.getByRole('menuitemradio').all()) {
				const check = (await row.locator('.ash-menu-trailing-check').boundingBox())!;
				const shortcut = (await row.locator('.ash-menu-keybinding').boundingBox())!;
				expect(shortcut.x - check.x - check.width).toBeCloseTo(8);
			}
			await expect(menu.getByRole('menuitem', { name: 'Stop and Send' }).locator('.ash-menu-trailing-slot')).toBeHidden();
		} else {
			await expect(queue.locator('.ash-menu-trailing-check, .ash-menu-keybinding')).toHaveCount(0);
		}
		await expect(menu.getByText('Ask in Side Chat', { exact: true })).toBeVisible();
		await expect(menu.getByText('Stop task', { exact: true })).toBeVisible();
		expect(await events()).toEqual([first]);
		await page.keyboard.press('Escape');
		await expect(followUpButton).toBeFocused();
		if (mode === 'Chat') {
			await followUpButton.click();
		} else {
			await followUpButton.press('Shift+F10');
			await expect(menu.getByText('Steer with Message', { exact: true })).toBeVisible();
			await expect(menu.getByText('Stop and Send', { exact: true })).toBeVisible();
			await menu.getByText('Add to Queue', { exact: true }).click();
		}
		const followUp = { kind: 'send', text: 'Follow up', ...(mode === 'Code' && { queue: 'queued' }) };
		await expect.poll(events).toEqual([first, followUp]);
		await expect(picker).toHaveCount(0);
		await expect(stop).toBeEnabled();
		expect((await stop.boundingBox())!.x).toBe(sendBox!.x);
		expect((await mic.boundingBox())!.x).toBe(micBox!.x);
		await stop.click();
		await expect.poll(events).toEqual([first, followUp, { kind: 'interrupt' }]);
		await page.evaluate(() => window.ashChatInputIntegration.setRunning(false));
		await expect(stop).toHaveCount(0);
		expect((await voice.boundingBox())!.x).toBe(sendBox!.x);
		expect((await mic.boundingBox())!.x).toBe(micBox!.x);
	});

	for (const mode of ['Chat', 'Code'] as const) test(`${mode} follow-up send options can stop without losing the running draft`, async () => {
		const { page } = browserTests;
		await page.goto(`/chatInput.html?inlineCode&compact&agentScreenshot${mode === 'Chat' ? '&replyChat' : '&codeMenu'}`);
		await page.evaluate(() => {
			window.ashChatInputIntegration.showModels();
			window.ashChatInputIntegration.setRunning(true);
		});
		const form = page.locator('.ash-chat-input-container');
		const editor = form.getByRole('textbox');
		const stop = form.getByRole('button', { name: 'Stop task', exact: true });
		const send = form.locator('.ash-chat-input-send-action');
		const menu = page.locator('.ash-action-widget');
		const events = () => page.evaluate(() => window.ashChatInputIntegration.queueState());
		await expect(stop).toBeVisible();
		await editor.pressSequentially('Keep this draft');
		await send.click({ button: 'right' });
		await menu.getByText('Stop task', { exact: true }).click();
		await expect.poll(events).toEqual([{ kind: 'interrupt' }]);
		expect(await page.evaluate(() => window.ashChatInputIntegration.dropState().text)).toBe('Keep this draft');
		await editor.press('Control+a');
		await editor.press('Backspace');
		await expect(send).toHaveCount(0);
		await expect(stop).toBeVisible();
		await editor.pressSequentially('Save for later');
		await send.press('Shift+F10');
		await menu.getByText('Add to Queue', { exact: true }).click();
		await expect.poll(events).toEqual([{ kind: 'interrupt' }, { kind: 'send', text: 'Save for later', queue: 'queued' }]);
		await expect(stop).toBeVisible();
	});

	for (const mode of ['Chat', 'Code'] as const) test(`${mode} shows the pending queue above the composer and preserves the draft through row actions`, async () => {
		const { page } = browserTests;
		await page.goto(`/chatInput.html?inlineCode&compact&agentScreenshot&sideChat${mode === 'Chat' ? '&replyChat' : '&codeMenu'}`);
		const form = page.locator('.ash-chat-input-container');
		const editor = form.getByRole('textbox');
		const list = page.getByRole('list', { name: 'Queued messages' });
		const events = () => page.evaluate(() => window.ashChatInputIntegration.queueState());
		await page.evaluate(() => {
			window.ashChatInputIntegration.showModels();
			window.ashChatInputIntegration.setRunning(true);
		});
		await editor.pressSequentially('Unsent draft');
		await expect(list).toHaveCount(0);
		await page.evaluate(async () => {
			const fixture = window.ashChatInputIntegration;
			await fixture.setQueueDefault('queue');
			fixture.setPendingRequests([{ id: 'one', text: 'Queued text', revision: 7, contextCount: 1 }, { id: 'two', text: 'Later' }], 'current-turn');
		});
		const rows = list.getByRole('listitem');
		await expect(rows).toHaveCount(2);
		const first = rows.first();
		await expect(first).toContainText('Queued text');
		await expect(first).toContainText('1 attached inputs');
		const box = (await list.boundingBox())!;
		const card = (await form.boundingBox())!;
		expect(box.y).toBeLessThan(card.y);
		expect(box.y + box.height).toBeGreaterThanOrEqual(card.y);
		expect(box.width).toBeLessThan(card.width);
		const more = first.getByRole('button', { name: 'More queued message actions' });
		const menu = page.locator('.ash-action-widget');
		await more.press('Enter');
		await expect(menu.getByText('Open in side chat', { exact: true })).toBeVisible();
		await expect(menu.getByText('Send queued message immediately', { exact: true })).toHaveCount(mode === 'Chat' ? 0 : 1);
		await page.keyboard.press('Escape');
		await expect(more).toBeFocused();
		expect(await events()).toEqual([]);
		await more.click();
		await menu.getByText('Turn off queueing', { exact: true }).click();
		await more.click();
		await expect(menu.getByText('Turn on queueing', { exact: true })).toBeVisible();
		await menu.getByText('Edit message', { exact: true }).click();
		await first.click({ button: 'right' });
		await menu.getByText('Open in side chat', { exact: true }).click();
		await first.getByRole('button', { name: 'Reorder queued message' }).dragTo(rows.last());
		await first.getByRole('button', { name: 'Steer', exact: true }).click();
		await rows.last().getByRole('button', { name: 'Remove queued message' }).click();
		const target = { sessionId: 'input-session', threadId: 'input-thread' };
		await expect.poll(events).toEqual([
			{ kind: 'edit', id: 'one' },
			{ kind: 'branch', turnId: 'current-turn', text: 'Queued text' },
			{ kind: 'move', target: { ...target, commandId: 'one', expectedRevision: 7 }, direction: 'down' },
			{ kind: 'steer', target: { ...target, commandId: 'one', expectedRevision: 7 }, turnId: 'current-turn' },
			{ kind: 'remove', target: { ...target, commandId: 'two', expectedRevision: 1 } },
		]);
		await page.evaluate(() => window.ashChatInputIntegration.setPendingRequests([], 'current-turn'));
		await expect(list).toHaveCount(0);
		await expect(editor).toBeFocused();
		expect(await page.evaluate(() => window.ashChatInputIntegration.dropState().text)).toBe('Unsent draft');
	});

	test('The pending queue dismisses obsolete menus, filters delivered messages and only steers eligible requests', async () => {
		const { page } = browserTests;
		await page.goto('/chatInput.html?inlineCode&compact&agentScreenshot&codeMenu');
		await page.evaluate(() => {
			window.ashChatInputIntegration.showModels();
			window.ashChatInputIntegration.setPendingRequests([{ id: 'one', text: 'Original' }], 'current-turn');
		});
		const list = page.getByRole('list', { name: 'Queued messages' });
		const menu = page.locator('.ash-action-widget');
		await expect(list.getByRole('button', { name: 'Steer', exact: true })).toBeVisible();
		await list.getByRole('button', { name: 'More queued message actions' }).click();
		await expect(menu).toBeVisible();
		await page.evaluate(() => window.ashChatInputIntegration.setPendingRequests([
			{ id: 'one', text: 'Changed', revision: 2, status: 'paused' },
			{ id: 'two', text: 'Busy', status: 'delivering' },
			{ id: 'three', text: 'Retry', status: 'rejected' },
			{ id: 'four', text: '/plan Separately' },
		], 'current-turn'));
		await expect(menu).toHaveCount(0);
		await expect(list.getByRole('listitem')).toHaveCount(3);
		await expect(list).toContainText('Paused');
		await expect(list).toContainText('Failed');
		await expect(list.getByRole('button', { name: 'Steer', exact: true })).toHaveCount(0);
		await list.getByRole('button', { name: 'More queued message actions' }).first().click();
		await menu.getByText('Send queued message immediately', { exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.ashChatInputIntegration.queueState())).toEqual([
			{ kind: 'immediate', target: { sessionId: 'input-session', threadId: 'input-thread', commandId: 'one', expectedRevision: 2 } },
		]);
		await list.getByRole('button', { name: 'More queued message actions' }).last().click();
		await expect(menu).toBeVisible();
		await page.evaluate(() => window.ashChatInputIntegration.setVisible(false));
		await expect(menu).toHaveCount(0);
	});

	test('Code follow-up button respects the default, Alt and the stop and send option', async () => {
		const { page } = browserTests;
		await page.goto('/chatInput.html?inlineCode&compact&agentScreenshot&codeMenu');
		await page.evaluate(async () => {
			window.ashChatInputIntegration.showModels();
			window.ashChatInputIntegration.setRunning(true);
			await window.ashChatInputIntegration.setQueueDefault('steer');
		});
		const form = page.locator('.ash-chat-input-container');
		const editor = form.getByRole('textbox');
		const send = form.locator('.ash-chat-input-send-action');
		await editor.pressSequentially('Steer');
		await send.click();
		await editor.pressSequentially('Later');
		await send.click({ modifiers: ['Alt'] });
		await editor.pressSequentially('Replace');
		await send.click({ button: 'right' });
		await page.locator('.ash-action-widget').getByText('Stop and Send', { exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.ashChatInputIntegration.queueState())).toEqual([
			{ kind: 'send', text: 'Steer', queue: 'steering' },
			{ kind: 'send', text: 'Later', queue: 'queued' },
			{ kind: 'interrupt' }, { kind: 'send', text: 'Replace' },
		]);
	});

	for (const mode of ['Chat', 'Code'] as const) test(`${mode} fits replies to the composer independently of window width`, async () => {
		const { page } = browserTests;
		const resizeWindow = (width: number) => page.setViewportSize({ width, height: 800 });
		const resizeComposer = (width: number) => page.locator('main').evaluate((main, width) => { main.style.width = width + 'px'; }, width);
		await resizeWindow(700);
		await page.goto(`/chatInput.html?inlineCode&compact&agentScreenshot&${mode === 'Chat' ? 'replyChat' : 'codeMenu'}`);
		await resizeComposer(376);
		const input = page.locator('.ash-chat-input-part');
		const card = input.locator('.ash-chat-input-container');
		const editor = card.getByRole('textbox');
		const field = card.locator('.ash-chat-input-editor');
		const actions = card.locator('.ash-chat-input-toolbars');
		const expanded = /\bexpanded\b/u;
		await page.evaluate(() => window.ashChatInputIntegration.showModels());
		await expect(card).toHaveClass(expanded);
		const welcomeHeight = (await field.boundingBox())!.height;
		await page.evaluate(() => window.ashChatInputIntegration.setHasConversation(true));
		await expect(input.locator('.ash-chat-input-footer .ash-chat-input-model-action')).toBeVisible();
		await expect.poll(async () => (await field.boundingBox())!.height).toBeLessThan(welcomeHeight);
		await expect(card).not.toHaveClass(expanded);
		const text = (await field.boundingBox())!;
		const buttons = (await actions.boundingBox())!;
		expect(buttons.y + buttons.height / 2).toBeCloseTo(text.y + text.height / 2, 0);
		await editor.focus();
		await page.keyboard.insertText('Short reply');
		await editor.press('Shift+ArrowLeft');
		const selection = () => page.evaluate(() => window.ashChatInputIntegration.inputSelection());
		const before = await selection();
		expect(before.anchor).not.toBe(before.active);
		await resizeWindow(1024);
		await expect(card).not.toHaveClass(expanded);
		await resizeComposer(234);
		await expect(card).toHaveClass(expanded);
		const stacked = (await field.boundingBox())!;
		expect(stacked.height).toBe(text.height);
		expect((await actions.boundingBox())!.y).toBeGreaterThanOrEqual(stacked.y + stacked.height);
		await resizeWindow(700);
		await expect(card).toHaveClass(expanded);
		await expect(editor).toBeFocused();
		expect(await selection()).toEqual(before);
		await expect(card.locator('.view-lines')).toHaveText('Short reply');
		await editor.press('ArrowRight');
		await editor.press('Shift+Enter');
		await expect.poll(async () => (await field.boundingBox())!.height).toBeGreaterThan(text.height);
		await editor.press('Backspace');
		await expect.poll(async () => (await field.boundingBox())!.height).toBe(text.height);
		await expect(card).toHaveClass(expanded);
		await page.evaluate(() => window.ashChatInputIntegration.setInputLayout('compact'));
		await expect(card).not.toHaveClass(expanded);
		await page.evaluate(() => window.ashChatInputIntegration.setInputLayout('auto'));
		await expect(card).toHaveClass(expanded);
		await resizeComposer(376);
		await expect(card).not.toHaveClass(expanded);
		await expect(editor).toBeFocused();
		await page.evaluate(() => window.ashChatInputIntegration.setHasConversation(false));
		await expect.poll(async () => (await field.boundingBox())!.height).toBe(welcomeHeight);
	});

	test('inline onboarding fits the reply field and restores the usual prompt without replacing a draft', async () => {
		const { page, info } = browserTests;
		await page.goto('/chatInput.html?inlineCode&compact&agentScreenshot&theme=light&replyChat');
		await page.locator('main').evaluate(main => { main.style.width = '348px'; });
		await page.evaluate(() => {
			window.ashChatInputIntegration.showModels();
			window.ashChatInputIntegration.setHasConversation(true);
		});
		const card = page.locator('.ash-chat-input-container');
		const input = card.getByRole('textbox');
		const placeholder = card.locator('.stanza-editor-placeholder-text');
		await expect(placeholder).toHaveText('Write a message…');
		await input.focus();
		await page.evaluate(() => window.ashChatInputIntegration.setOnboardingPlaceholder('Write a message or type @…'));
		await expect(placeholder).toHaveText('Write a message or type @…');
		await expect(card).not.toHaveClass(/\bexpanded\b/u);
		await expect.poll(() => placeholder.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
		await card.screenshot({ path: info.outputPath('reply-onboarding.png') });
		await page.keyboard.insertText('Keep this draft');
		await expect(placeholder).toBeHidden();
		await page.evaluate(() => window.ashChatInputIntegration.setOnboardingPlaceholder(undefined));
		await expect(input).toBeFocused();
		await expect(card.locator('.view-lines')).toHaveText('Keep this draft');
		await input.press('ControlOrMeta+a');
		await input.press('Backspace');
		await expect(placeholder).toBeVisible();
		await expect(placeholder).toHaveText('Write a message…');
	});

	for (const mode of ['Chat', 'Code'] as const) test(`${mode} measures the localized reply placeholder between the two toolbars`, async () => {
		const { page } = browserTests;
		await page.goto(`/chatInput.html?inlineCode&compact&agentScreenshot&${mode === 'Chat' ? 'replyChat' : 'codeMenu'}`);
		await page.evaluate(() => {
			window.ashChatInputIntegration.showModels();
			window.ashChatInputIntegration.setHasConversation(true);
		});
		const card = page.locator('.ash-chat-input-container');
		const field = card.locator('.ash-chat-input-editor');
		const editor = card.getByRole('textbox');
		const placeholder = card.locator('.stanza-editor-placeholder-text');
		const expanded = /\bexpanded\b/u;
		const resize = (width: number) => page.locator('main').evaluate((main, width) => { main.style.width = width + 'px'; }, width);
		await resize(376);
		await expect(placeholder).toHaveText('Write a message…');
		await expect(card).not.toHaveClass(expanded);
		const inline = (await field.boundingBox())!;
		const controls = 376 - inline.width;
		const hint = await placeholder.evaluate(node => {
			const range = document.createRange();
			range.selectNodeContents(node);
			return range.getBoundingClientRect().width;
		});
		// At the exact fit, include the two 16px insets and the editor's 96px minimum.
		const exactFit = controls + Math.max(96, Math.round(hint) + 32);
		await resize(exactFit - 1);
		await expect(card).toHaveClass(expanded);
		await expect.poll(() => placeholder.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
		expect((await field.boundingBox())!.height).toBe(inline.height);
		await resize(exactFit);
		await expect(card).not.toHaveClass(expanded);
		await resize(exactFit - 1);
		await expect(card).toHaveClass(expanded);
		await page.evaluate(() => window.ashChatInputIntegration.setLocale('zh-CN'));
		await expect(placeholder).toHaveText('输入消息…');
		await expect(card).not.toHaveClass(expanded);
		await page.evaluate(() => window.ashChatInputIntegration.setLocale('en'));
		await expect(card).toHaveClass(expanded);
		await page.evaluate(() => window.ashChatInputIntegration.setInputLayout('compact'));
		await expect(card).not.toHaveClass(expanded);
		await page.evaluate(() => window.ashChatInputIntegration.setInputLayout('auto'));
		await expect(card).toHaveClass(expanded);
		await editor.focus();
		await page.keyboard.insertText('OK');
		await expect(card.locator('.view-lines')).toHaveText('OK');
		await expect(card).toHaveClass(expanded);
		// Send displaces Voice. The extra button must not change the resting width of the hint.
		await resize(exactFit);
		await expect(card).not.toHaveClass(expanded);
		await expect(editor).toBeFocused();
		await editor.press('ControlOrMeta+a');
		await editor.press('Backspace');
		await expect(placeholder).toBeVisible();
		await expect(card).not.toHaveClass(expanded);
	});

	for (const mode of ['Chat', 'Code'] as const) test(`${mode} uses one row in a narrow conversation and restores the draft layout`, async () => {
		const { page } = browserTests;
		await page.goto(`/chatInput.html?inlineCode&compact&agentScreenshot&theme=light&${mode === 'Chat' ? 'replyChat' : 'codeMenu'}`);
		await page.locator('main').evaluate(main => { main.style.width = '376px'; });
		const input = page.locator('.ash-chat-input-part');
		const card = input.locator('.ash-chat-input-container');
		const editor = card.getByRole('textbox');
		const picker = '.ash-chat-input-model-action';
		const footer = input.locator('.ash-chat-input-footer');
		const expanded = /\bexpanded\b/u;
		await page.evaluate(() => window.ashChatInputIntegration.showModels());
		await expect(card).toHaveClass(expanded);
		await expect(card.locator(picker)).toBeVisible();
		await page.evaluate(() => {
			window.ashChatInputIntegration.setHasConversation(true);
			window.ashChatInputIntegration.setContextUsage(true, 1_000_000, 107_200);
		});
		await expect(card).not.toHaveClass(expanded);
		await expect(card.locator('.stanza-editor-placeholder-text')).toHaveText('Write a message…');
		await expect(footer.locator(picker)).toBeVisible();
		await expect(input.locator(picker)).toHaveCount(1);
		await expect(input.locator('.ash-chat-context-usage-button')).toHaveCount(mode === 'Code' ? 1 : 0);
		await expect.poll(async () => (await card.boundingBox())?.height).toBe(46);
		await input.screenshot({ path: browserTests.info.outputPath(`follow-up-${mode}.png`) });
		const model = footer.locator(picker);
		await model.press('ArrowDown');
		const menu = page.getByRole('dialog', { name: 'Choose a chat model' });
		await expect(menu).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(menu).toBeHidden();
		await expect(model).toBeFocused();
		await editor.focus();
		await page.keyboard.insertText('Short reply');
		await expect(card).not.toHaveClass(expanded);
		await page.evaluate(() => window.ashChatInputIntegration.setInputLayout('stacked'));
		await expect(card).toHaveClass(expanded);
		await expect(footer.locator(picker)).toBeVisible();
		await page.evaluate(() => window.ashChatInputIntegration.setInputLayout('auto'));
		await expect(card).not.toHaveClass(expanded);
		await expect(editor).toBeFocused();
		await expect(card.locator('.view-lines')).toHaveText('Short reply');
		await page.keyboard.insertText(' with more detail'.repeat(8));
		await expect(card).toHaveClass(expanded);
		await page.keyboard.press('ControlOrMeta+a');
		await page.keyboard.press('Backspace');
		await expect(card).not.toHaveClass(expanded);
		await page.keyboard.insertText('/config');
		await expect(footer.locator(picker)).toBeVisible();
		await page.evaluate(() => window.ashChatInputIntegration.setHasConversation(false));
		await expect(card).toHaveClass(expanded);
		await expect(card.locator(picker)).toBeVisible();
		await expect(input.locator(picker)).toHaveCount(1);
		await expect(editor).toBeFocused();
	});

	for (const mode of ['Chat', 'Code'] as const) test(`${mode} keeps the model available while entering a slash command`, async () => {
		const { page } = browserTests;
		const form = await openComposer(mode);
		const editor = form.getByRole('textbox');
		const model = form.locator('.ash-chat-input-model-action');
		await expect(model).toBeVisible();
		await editor.focus();
		await page.keyboard.insertText('/');
		await expect(form.locator('.stanza-editor-completion.visible')).toBeVisible();
		await expect(model).toBeVisible();
		await page.keyboard.press('Escape');
		await page.keyboard.insertText('config');
		await expect(model).toBeVisible();
		await expect(form.locator('.ash-chat-input-voice-action')).toBeVisible();
		await expect(form.locator('.ash-chat-input-send-action')).toBeVisible();
	});

	for (const mode of ['Chat', 'Code'] as const) test(`${mode} opens dictation settings from the microphone with right-click and Shift+F10`, async () => {
		const { page } = browserTests;
		const form = await openComposer(mode);
		const mic = form.getByRole('button', { name: 'Dictate message', exact: true });
		await expect(mic).toBeVisible();
		await expect(form.locator('.ash-chat-input-mic button')).toHaveCount(1);
		const settings = page.getByRole('menuitem', { name: 'Dictation settings', exact: true });
		// Dictation is unavailable in this fixture, but its context menu is still usable.
		await expect(mic).toBeDisabled();
		await mic.hover();
		await page.mouse.down({ button: 'right' });
		await page.mouse.up({ button: 'right' });
		await expect(settings).toBeVisible();
		await expect(page.getByRole('meter', { name: 'Microphone input level' })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(mic).toBeFocused();
		await mic.press('Shift+F10');
		await expect(settings).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(mic).toBeFocused();
	});

	test('New project in the draft picker runs the Agent Window creation command', async () => {
		const { page } = browserTests;
		await page.goto('/chatInput.html?compact&agentScreenshot&draftProject');
		await page.getByRole('button', { name: 'Project', exact: true }).click();
		await expect(page.getByText('Create project from folder…', { exact: true })).toHaveCount(0);
		await page.getByText('New project', { exact: true }).click();
		await expect.poll(async () => JSON.parse(await page.getByLabel('Opened sources').innerText())).toContainEqual({
			command: 'sessions.createProject', resource: { behavior: 'select', mode: 'chat' },
		});
	});

	for (const locale of ['en', 'zh-CN']) test(`Chat and Code share the Upload and catalog actions in ${locale}`, async () => {
		const { page } = browserTests;
		const chinese = locale === 'zh-CN';
		await page.goto(`/sessions.html?catalog&projectCreation&locale=${locale}`);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const navigation = page.locator('.ash-sessions-activity-content');
		const add = page.locator('.ash-sessions-chat-slot.active').getByRole('button', { name: chinese ? '添加上下文' : 'Add context', exact: true });
		const menu = page.getByRole('menu', { name: chinese ? '添加内容或上下文' : 'Add content or context', exact: true });
		const rows = () => menu.locator('[role="menuitem"], [role="separator"]').evaluateAll(items => items.map(item => item.getAttribute('aria-label')));
		const upload = chinese ? '上传' : 'Upload';
		const folder = chinese ? '添加文件夹' : 'Add folder';
		const uploadIcon = menu.getByRole('menuitem', { name: upload, exact: true }).locator('[data-ash-icon-id="upload"]');
		const catalogs = chinese ? ['插件', '技能'] : ['Plugins', 'Skills'];
		await navigation.getByRole('button', { name: chinese ? '新建聊天' : 'New Chat', exact: true }).click();
		await expect(add.locator('[data-ash-icon-id="add-large"]')).toBeVisible();
		await expect(add.locator('.ash-chat-permission-indicator')).toHaveCount(0);
		await add.press('Enter');
		await expect(menu.getByRole('menuitem', { name: upload, exact: true })).toBeFocused();
		expect(await rows()).toEqual([upload, folder, null, 'Artifacts', ...catalogs]);
		await expect(uploadIcon).toBeVisible();
		await page.screenshot({ path: browserTests.info.outputPath(`chat-add-${locale}.png`) });
		await page.keyboard.press('Escape');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await navigation.getByRole('button', { name: chinese ? '新建会话' : 'New Session', exact: true }).click();
		await expect(add).toHaveAccessibleDescription(chinese ? '权限：手动' : 'Permissions: Manual');
		await add.click();
		await expect(menu).toBeFocused();
		expect(await rows()).toEqual([upload, folder, null, ...catalogs, chinese ? '权限模式' : 'Permission mode']);
		await expect(uploadIcon).toBeVisible();
		await page.screenshot({ path: browserTests.info.outputPath(`code-add-${locale}.png`) });
		const permission = menu.getByRole('menuitem', { name: chinese ? '权限模式' : 'Permission mode', exact: true });
		await expect(permission).toHaveAccessibleDescription(chinese ? '手动' : 'Manual');
		const hint = permission.locator('.ash-menu-hint');
		await expect(hint).toHaveText(chinese ? '手动' : 'Manual');
		const value = (await hint.boundingBox())!;
		const arrow = (await permission.locator('.ash-submenu-indicator').boundingBox())!;
		expect(arrow.x - value.x - value.width).toBeCloseTo(8);
		await permission.hover();
		const modes = page.getByRole('menu', { name: chinese ? '权限模式' : 'Permission mode', exact: true });
		await expect(modes.getByRole('menuitemradio')).toHaveCount(3);
		for (const row of await modes.getByRole('menuitemradio').all()) {
			await expect(row.locator('.ash-icon-label-text')).toHaveCSS('font-size', '14px');
			await expect(row.locator('.ash-icon-label-description')).toHaveCSS('font-size', '13px');
			await expect(row.locator('.ash-icon-label-description')).toHaveCSS('line-height', '17px');
		}
		await expect(modes.getByRole('menuitemradio', { checked: true })).toHaveAccessibleName(chinese ? '手动' : 'Manual');
		await page.screenshot({ path: browserTests.info.outputPath(`code-permissions-${locale}.png`) });
		await permission.press('ArrowRight');
		await page.keyboard.press('Escape');
		await expect(permission).toBeFocused();
		await page.evaluate(() => {
			Object.defineProperty(window, 'showDirectoryPicker', {
				value: async () => (await navigator.storage.getDirectory()).getDirectoryHandle('Empty', { create: true }),
			});
		});
		await menu.getByRole('menuitem', { name: folder, exact: true }).press('Enter');
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await expect(page.locator('.ash-sessions-chat-slot.active .ash-chat-code-reference')).toHaveText('Empty');
		const input = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor').getByRole('textbox');
		await expect(input).toBeFocused();
		await new QuickAccess(page).runCommand('sessions.chat.selectContextSource');
		const search = page.getByRole('dialog').getByRole('combobox');
		await expect(search).toBeFocused();
		await search.press('Escape');
		await expect(input).toBeFocused();
	});

	test('Code permission changes confirm Bypass and restore Auto without clearing the draft', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?multiHost&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('[data-action-id="sessions.newSession"] button').click();
		const active = page.locator('.ash-sessions-chat-slot.active');
		const input = active.locator('.ash-chat-input-editor').getByRole('textbox');
		await input.focus();
		await page.keyboard.insertText('Keep the draft');
		const add = active.getByRole('button', { name: 'Add context', exact: true });
		const plus = add.locator('[data-ash-icon-id="add-large"]');
		const manual = add.locator('[data-ash-icon-id="hand"]');
		const bypass = add.locator('[data-ash-icon-id="unlimited"]');
		const auto = add.locator('[data-ash-icon-id="sparkle"]');
		const selectMode = async (name: string) => {
			await add.click();
			await page.getByRole('menuitem', { name: 'Permission mode', exact: true }).hover();
			await page.getByRole('menuitemradio', { name, exact: true }).click();
		};
		const dialog = page.getByRole('dialog').filter({ hasText: 'Skip most permission approvals?' });
		await expect(manual).toBeVisible();
		await expect(plus).toBeHidden();
		const bounds = await add.boundingBox();
		await page.screenshot({ path: browserTests.info.outputPath('permission-manual.png') });
		await add.hover();
		await expect(plus).toBeVisible();
		await expect(manual).toBeHidden();
		expect(await add.boundingBox()).toEqual(bounds);
		await page.screenshot({ path: browserTests.info.outputPath('permission-hover.png') });
		await active.locator('.ash-chat-input-editor').hover();
		await expect(manual).toBeVisible();
		await expect(plus).toBeHidden();
		await selectMode('Bypass permissions');
		await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
		await expect(manual).toBeVisible();
		await selectMode('Bypass permissions');
		await dialog.getByRole('button', { name: 'Bypass permissions', exact: true }).click();
		await expect(bypass).toBeVisible();
		await expect(bypass).toHaveClass(/warning/);
		await page.screenshot({ path: browserTests.info.outputPath('permission-bypass.png') });
		await selectMode('Auto');
		await expect(auto).toBeVisible();
		await expect(add).toHaveAccessibleDescription('Permissions: Auto');
		expect(await add.boundingBox()).toEqual(bounds);
		await page.screenshot({ path: browserTests.info.outputPath('permission-auto.png') });
		await expect(active.locator('.ash-chat-input-editor .view-lines')).toHaveText('Keep the draft');
		await add.click();
		const permission = page.getByRole('menuitem', { name: 'Permission mode' });
		await expect(permission).toHaveAccessibleDescription('Auto');
		await permission.hover();
		const checked = page.getByRole('menuitemradio', { name: 'Auto', checked: true, exact: true });
		await expect(checked.locator('.ash-menu-trailing-check .ash-icon-check-large')).toBeVisible();
		await page.screenshot({ path: browserTests.info.outputPath('code-permissions-auto.png') });
	});

	test('the Chat add menu selects all artifact types in place and keeps draft content', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?catalog');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'New Chat', exact: true }).click();
		const form = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-container');
		const input = form.getByRole('textbox');
		await input.focus();
		await page.keyboard.insertText('Keep this draft');
		const add = form.getByRole('button', { name: 'Add context' });
		const pill = form.locator('.ash-chat-input-artifact-pill');
		for (const kind of chatCreationKinds) {
			await add.press('Enter');
			await page.getByRole('menuitem', { name: 'Artifacts', exact: true }).press('ArrowRight');
			const types = page.getByRole('menu', { name: 'Artifacts', exact: true });
			await types.locator(`[data-ash-icon-id="${kind}-large"]`).click();
			await expect(input).toBeFocused();
			await expect(pill).toHaveAttribute('data-artifact-kind', kind);
			await expect(form.locator('.view-lines')).toHaveText('Keep this draft');
			await expect(page.locator('.ash-library')).toBeHidden();
		}
		await pill.getByRole('button').click();
		await expect(pill).toHaveCount(0);
		await expect(form.locator('.view-lines')).toHaveText('Keep this draft');
	});

	test('Chat keeps the reply composer in place while a saved chat loads', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?catalog&multiHost&sessionMode=chat&reviewTurn&themeReply=Fixture%20reply');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const newChat = page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'New Chat', exact: true });
		await newChat.click();
		const chat = page.locator('.ash-native-chat:visible');
		const transcript = chat.locator('.ash-chat-transcript-viewport');
		const input = chat.locator('.ash-chat-input-part');
		const card = input.locator('.ash-sessions-chat-input-card');
		const model = '.ash-chat-input-model-action';
		await expect(card.locator(model)).toBeVisible();

		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.pauseHistory());
		await page.locator('[data-part="sidebar"]').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await expect(transcript).toHaveAttribute('aria-busy', 'true');
		await expect(input.locator('.ash-chat-status, .ash-chat-status-summary')).toBeHidden();
		await expect(input.locator(`.ash-chat-input-footer ${model}`)).toBeVisible();
		const loadingBounds = await card.boundingBox();

		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.resumeHistory());
		await expect(chat.getByText('Fixture reply', { exact: true })).toBeVisible();
		await expect(transcript).toHaveAttribute('aria-busy', 'false');
		expect(await card.boundingBox()).toEqual(loadingBounds);

		await newChat.click();
		await expect(card.locator(model)).toBeVisible();
	});

	test('compact Chat keeps the project and artifact in either order across sidebar and library actions', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?catalog&search&compactChat&pinnedProject=search-project');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const navigation = page.locator('.ash-sessions-activity-content');
		await navigation.getByRole('button', { name: 'New Chat', exact: true }).click();
		const form = page.locator('.ash-compact-chat-view .ash-chat-input-container');
		const input = form.getByRole('textbox');
		const project = form.locator('.ash-chat-input-workspace-picker');
		const pill = form.locator('.ash-chat-input-artifact-pill');
		await page.evaluate(() => {
			Object.defineProperty(window, 'showDirectoryPicker', {
				value: async () => (await navigator.storage.getDirectory()).getDirectoryHandle('References', { create: true }),
			});
		});
		const add = form.getByRole('button', { name: 'Add context' });
		await add.click();
		await page.getByRole('menuitem', { name: 'Add folder', exact: true }).click();
		const attachment = form.locator('.ash-chat-code-reference');
		await expect(attachment).toHaveText('References');
		await input.focus();
		await page.keyboard.insertText('Keep this draft');
		await navigation.getByRole('button', { name: 'Your library', exact: true }).hover();
		await navigation.getByRole('button', { name: 'New artifact', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Design', exact: true }).click();
		await expect(pill).toHaveAttribute('data-artifact-kind', 'design');
		const row = page.locator('.ash-sessions-list[data-mode="chat"] [data-project-id="search-project"]');
		await row.hover();
		await row.getByRole('button', { name: 'New chat in this project' }).click();
		await expect(input).toBeFocused();
		await expect(project).toContainText('Search project fixture');
		await expect(pill).toHaveAttribute('data-artifact-kind', 'design');
		await expect(form.locator('.view-lines')).toContainText('Keep this draft');
		await expect(attachment).toHaveText('References');
		await pill.getByRole('button').click();
		await expect(project).toContainText('Search project fixture');
		await expect(input).toBeFocused();
		await navigation.getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-new-artifact-button[data-creation-kind="slides"]').click();
		await expect(project).toContainText('Search project fixture');
		await expect(pill).toHaveAttribute('data-artifact-kind', 'slides');
		await expect(form.locator('.view-lines')).toContainText('Keep this draft');
		await expect(attachment).toHaveText('References');
		await navigation.getByRole('button', { name: 'New Chat', exact: true }).click();
		await expect(pill).toHaveCount(0);
		await expect(project).not.toContainText('Search project fixture');
		await expect(form.locator('.view-lines')).not.toContainText('Keep this draft');
		await expect(attachment).toHaveCount(0);
	});

	test('the project shortcut keeps text, files and folders without requiring an artifact type', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?catalog&search&compactChat&pinnedProject=search-project');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const nav = page.locator('.ash-sessions-activity-content');
		const form = page.locator('.ash-compact-chat-view .ash-chat-input-container');
		const row = page.locator('.ash-sessions-list[data-mode="chat"] [data-project-id="search-project"]');
		const add = form.getByRole('button', { name: 'Add context' });
		const references = form.locator('.ash-chat-code-reference');
		await page.evaluate(() => {
			Object.defineProperty(window, 'showDirectoryPicker', {
				value: async () => (await navigator.storage.getDirectory()).getDirectoryHandle('References', { create: true }),
			});
		});
		for (const content of ['text', 'file', 'folder']) {
			await nav.getByRole('button', { name: 'New Chat', exact: true }).click();
			if (content === 'text') {
				await form.getByRole('textbox').focus();
				await page.keyboard.insertText('Keep this draft');
			} else {
				await add.click();
				if (content === 'file') {
					const chooser = page.waitForEvent('filechooser');
					await page.getByRole('menuitem', { name: /^Upload/ }).click();
					await (await chooser).setFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('notes') });
				} else {
					await page.getByRole('menuitem', { name: 'Add folder', exact: true }).click();
				}
				await expect(references).toHaveCount(1);
			}
			await row.hover();
			await row.getByRole('button', { name: 'New chat in this project' }).click();
			await expect(form.locator('.ash-chat-input-workspace-picker')).toContainText('Search project fixture');
			if (content === 'text') await expect(form.locator('.view-lines')).toContainText('Keep this draft');
			else await expect(references).toHaveText(content === 'file' ? 'notes.md' : 'References');
		}
	});

	test('a late file choice cannot enter the next chat', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?catalog&search&compactChat');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const fresh = page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'New Chat', exact: true });
		await fresh.click();
		const form = page.locator('.ash-compact-chat-view .ash-chat-input-container');
		await form.getByRole('button', { name: 'Add context' }).click();
		const opening = page.waitForEvent('filechooser');
		await page.getByRole('menuitem', { name: /^Upload/ }).click();
		const chooser = await opening;
		await fresh.click();
		await form.getByRole('textbox').focus();
		await page.keyboard.insertText('Second draft');
		expect(await chooser.element().evaluate(input => input.isConnected)).toBe(false);
		await chooser.setFiles({ name: 'late.md', mimeType: 'text/markdown', buffer: Buffer.from('first draft only') });
		await expect(form.locator('.view-lines')).toHaveText('Second draft');
		await expect(form.locator('.ash-chat-code-reference')).toHaveCount(0);
	});

	test('a gallery opened without a composer cannot borrow the parked chat', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?catalog&search&compactChat');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const nav = page.locator('.ash-sessions-activity-content');
		await nav.getByRole('button', { name: 'New Chat', exact: true }).click();
		const form = page.locator('.ash-compact-chat-view .ash-chat-input-container');
		await form.getByRole('textbox').focus();
		await page.keyboard.insertText('Parked draft');
		await nav.getByRole('button', { name: 'Projects', exact: true }).click();
		await expect(page.locator('.ash-projects-view .ash-project-card-open')).toBeVisible();
		await nav.getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-new-artifact-button[data-creation-kind="docs"]').click();
		await expect(form.locator('.ash-chat-input-artifact-pill')).toHaveAttribute('data-artifact-kind', 'docs');
		await expect(form.locator('.view-lines')).not.toContainText('Parked draft');
	});

	test('the session Chat gallery returns to the selected draft after switching library tabs', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?catalog&search');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const nav = page.locator('.ash-sessions-activity-content');
		await nav.getByRole('button', { name: 'New Chat', exact: true }).click();
		const form = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-container');
		await form.getByRole('textbox').focus();
		await page.keyboard.insertText('Session draft');
		await nav.getByRole('button', { name: 'Your library', exact: true }).click();
		const tabs = page.getByRole('tablist', { name: 'Your library' });
		await tabs.getByRole('tab', { name: 'Chats' }).click();
		await expect(page.getByRole('searchbox', { name: 'Search chats' })).toBeVisible();
		await tabs.getByRole('tab', { name: 'Artifacts' }).click();
		await page.locator('.ash-new-artifact-button[data-creation-kind="motion"]').click();
		await expect(form.locator('.ash-chat-input-artifact-pill')).toHaveAttribute('data-artifact-kind', 'motion');
		await expect(form.locator('.view-lines')).toContainText('Session draft');
	});

	test('the gallery and sidebar edit the project composer that opened them', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?catalog&search&compactChat');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const nav = page.locator('.ash-sessions-activity-content');
		await nav.getByRole('button', { name: 'New Chat', exact: true }).click();
		const chat = page.locator('.ash-compact-chat-view .ash-chat-input-container');
		await chat.getByRole('textbox').focus();
		await page.keyboard.insertText('Unrelated chat');
		await nav.getByRole('button', { name: 'Projects', exact: true }).click();
		await page.locator('.ash-projects-view .ash-project-card-open').click();
		const project = page.locator('.ash-projects-composer');
		await project.getByRole('textbox').focus();
		await page.keyboard.insertText('Project draft');
		const gallery = nav.getByRole('button', { name: 'Your library', exact: true });
		await gallery.hover();
		await nav.getByRole('button', { name: 'New artifact', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Design', exact: true }).click();
		const pill = project.locator('.ash-chat-input-artifact-pill');
		await expect(pill).toHaveAttribute('data-artifact-kind', 'design');
		await gallery.click();
		await page.locator('.ash-new-artifact-button[data-creation-kind="slides"]').click();
		await expect(project.getByRole('textbox')).toBeFocused();
		await expect(pill).toHaveAttribute('data-artifact-kind', 'slides');
		await expect(project.locator('.view-lines')).toContainText('Project draft');
		await expect(chat).not.toBeVisible();
		await expect(chat.locator('.ash-chat-input-artifact-pill')).toHaveCount(0);
	});

	test('a new project chat can select Design in place and clear the project independently', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?catalog&search&compactChat&pinnedProject=search-project');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const row = page.locator('.ash-sessions-list[data-mode="chat"] [data-project-id="search-project"]');
		await row.hover();
		await row.getByRole('button', { name: 'New chat in this project' }).click();
		const form = page.locator('.ash-compact-chat-view .ash-chat-input-container');
		const project = form.locator('.ash-chat-input-workspace-picker');
		await expect(project).toContainText('Search project fixture');
		await form.getByRole('button', { name: 'Add context' }).click();
		await page.getByRole('menuitem', { name: 'Artifacts' }).hover();
		await page.getByRole('menuitemcheckbox', { name: 'Design', exact: true }).click();
		await expect(form.getByRole('textbox')).toBeFocused();
		await expect(project).toContainText('Search project fixture');
		await expect(form.getByText('What should this design show?', { exact: true })).toBeVisible();
		await form.getByRole('button', { name: 'Clear project' }).click();
		await expect(project).not.toContainText('Search project fixture');
		await expect(form.locator('.ash-chat-input-artifact-pill')).toHaveAttribute('data-artifact-kind', 'design');
		await expect(form.getByText('What should this design show?', { exact: true })).toBeVisible();
	});

	test('the project page selects an artifact on its own composer', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?catalog&search');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Projects', exact: true }).click();
		await page.locator('.ash-projects-view .ash-project-card-open').click();
		const form = page.locator('.ash-projects-composer');
		await form.getByRole('button', { name: 'Add context' }).click();
		await page.getByRole('menuitem', { name: 'Artifacts' }).hover();
		await page.getByRole('menuitemcheckbox', { name: 'Docs', exact: true }).click();
		await expect(form.locator('.ash-chat-input-artifact-pill')).toHaveAttribute('data-artifact-kind', 'docs');
		await expect(form.getByRole('textbox')).toBeFocused();
	});

	test('New project in the Code picker opens the project form and keeps the draft', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?projectCreation&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'New Session', exact: true }).click();
		const chat = page.locator('.ash-sessions-chat-slot.active');
		const picker = chat.locator('.ash-sessions-workspace-picker');
		await picker.click();
		await expect(page.getByText('Create project from folder…', { exact: true })).toHaveCount(0);
		await page.getByText('New project', { exact: true }).filter({ visible: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Create a project' });
		await expect(dialog.getByRole('button', { name: 'Add folder', exact: true })).toBeVisible();
		await dialog.getByRole('textbox', { name: 'What are you working on?' }).fill('Research');
		await dialog.getByRole('button', { name: 'Create', exact: true }).click();
		await expect(dialog).toBeHidden();
		await expect(picker).toContainText('Research');
	});

	test('the upload shortcut keeps its full width and aligns with the inset submenu arrow', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?catalog');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'New Chat', exact: true }).click();
		const add = page.locator('.ash-sessions-chat-slot.active').getByRole('button', { name: 'Add context', exact: true });
		await expect(add).toHaveAttribute('aria-haspopup', 'menu');
		await expect(add).toHaveAttribute('aria-expanded', 'false');
		const menu = page.getByRole('menu', { name: 'Add content or context' });
		const upload = menu.getByRole('menuitem', { name: 'Upload', exact: true });
		const artifacts = menu.getByRole('menuitem', { name: 'Artifacts' });
		await add.click();
		await expect(menu).toBeFocused();
		await add.click();
		await expect(menu).toHaveCount(0);
		await expect(add).toHaveAttribute('aria-expanded', 'false');
		await add.click();
		await expect(menu).toBeFocused();
		await artifacts.hover();
		await expect(artifacts).toHaveAttribute('aria-expanded', 'true');
		const shortcut = (await upload.locator('.ash-menu-keybinding kbd').boundingBox())!;
		const arrow = (await artifacts.locator('.ash-submenu-indicator').boundingBox())!;
		expect(shortcut.width).toBeGreaterThan(arrow.width);
		expect(arrow.width).toBe(16);
		expect(shortcut.x + shortcut.width).toBeCloseTo(arrow.x + arrow.width - 4, 0);
	});

	test('the draft Add menu selects the first item only for keyboard activation', async () => {
		const { page } = browserTests;
		await page.goto('/chatInput.html?compact&agentScreenshot&draftProject');
		const add = page.locator('.ash-chat-input-attachment-toolbar .ash-menu-entry').getByRole('button', { name: 'Add context', exact: true });
		const menu = page.getByRole('menu', { name: 'Add content or context' });
		await expect(add).toHaveAttribute('aria-haspopup', 'menu');
		await add.press('Enter');
		await expect(add).toHaveAttribute('aria-expanded', 'true');
		await expect(menu.getByRole('menuitem', { name: 'Upload', exact: true })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(add).toHaveAttribute('aria-expanded', 'false');
		await add.click();
		await expect(menu).toBeFocused();
		await expect(menu.getByRole('menuitem', { name: 'Add to project' })).toHaveCount(0);
		await expect(menu.getByRole('menuitem', { name: 'Design system' })).toBeVisible();
	});

	test('Add and Project share the draft toolbar and support arrow navigation', async () => {
		const { page } = browserTests;
		await page.goto('/chatInput.html?compact&agentScreenshot&draftProject');
		const toolbar = page.locator('.ash-chat-input-attachment-toolbar');
		await expect(toolbar).toHaveRole('toolbar');
		const add = toolbar.getByRole('button', { name: 'Add context', exact: true });
		const project = toolbar.getByRole('button', { name: 'Project', exact: true });
		await add.press('ArrowRight');
		await expect(project).toBeFocused();
		await project.press('ArrowLeft');
		await expect(add).toBeFocused();
		await page.goto('/chatInput.html?compact&agentScreenshot');
		await expect(add).toBeVisible();
		await expect(toolbar.locator('[data-action-id]')).toHaveCount(1);
	});

	test('the draft project picker lifts both bars vertically in sequence and keeps the tray still', async () => {
		const { page } = browserTests;
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.goto('/chatInput.html?compact&agentScreenshot&draftProject');
		const picker = page.locator('.ash-chat-input-workspace-picker');
		const icon = picker.locator('.ash-icon-projects');
		await expect(picker).toBeEnabled();
		const bounds = await picker.boundingBox();
		const isStill = () => icon.evaluate(element => element.getAnimations({ subtree: true }).length === 0);
		expect(await isStill()).toBe(true);
		await expect(icon.locator('.ash-icon-font-layer').first()).toBeHidden();
		await picker.hover();
		const layers = await icon.locator('.ash-icon-font-layer').evaluateAll(elements => Object.fromEntries(elements.map(element => {
			const id = element.getAttribute('data-ash-icon-layer');
			const [animation] = element.getAnimations();
			if (!animation) return [id, null];
			const timing = animation.effect!.getComputedTiming();
			animation.pause();
			animation.currentTime = (timing.delay ?? 0) + Number(timing.duration) * 0.43;
			const style = getComputedStyle(element);
			return [id, [timing.iterations, timing.delay, style.translate, style.rotate]];
		})));
		expect(layers).toEqual({
			'part-tray': null,
			'part-middle': [1, 0, '0px -1px', 'none'],
			'part-top': [1, 55, '0px -2px', 'none'],
		});
		expect(await picker.boundingBox()).toEqual(bounds);
		await picker.screenshot({ path: browserTests.info.outputPath('draft-project-hover.png') });
		await page.mouse.move(0, 0);
		expect(await isStill()).toBe(true);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await picker.hover();
		expect(await isStill()).toBe(true);
		await picker.click();
		await page.getByText('Notes', { exact: true }).click();
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await picker.hover();
		await expect(icon).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Clear project' })).toBeVisible();
	});

	test('the project picker keeps its spacing and shares one hover background with the clear action', async () => {
		const { page } = browserTests;
		await page.goto('/chatInput.html?compact&agentScreenshot&draftProject');
		const transparent = 'rgba(0, 0, 0, 0)';
		const pill = page.locator('.ash-chat-input-project-pill');
		const picker = page.locator('.ash-chat-input-workspace-picker');
		const label = picker.locator('.ash-button-label');
		const spacing = async () => ({
			padding: await picker.evaluate(element => getComputedStyle(element).padding),
			x: (await picker.boundingBox())!.x,
		});
		await expect(picker).toBeEnabled();
		await expect(picker).toHaveCSS('background-color', transparent);
		const before = await spacing();
		const add = page.locator('[data-action-id="ash.chat.input.attach"] button');
		const addBounds = (await add.boundingBox())!;
		expect(await picker.boundingBox()).toMatchObject({ width: addBounds.width, height: addBounds.height, y: addBounds.y });
		const icon = (await picker.locator('.ash-icon-projects').boundingBox())!;
		await expect(picker).toHaveAccessibleName('Project');
		await expect(label).toBeHidden();
		expect(icon.x - before.x).toBe(((await picker.boundingBox())!.width - icon.width) / 2);
		const centered = (size: number) => ({
			x: icon.x + (icon.width - size) / 2, y: icon.y + (icon.height - size) / 2,
			width: size, height: size,
		});
		await picker.hover();
		await expect(picker).not.toHaveCSS('background-color', transparent);
		const hoverBackground = await picker.evaluate(element => getComputedStyle(element).backgroundColor);
		await picker.click();
		await page.getByText('Notes', { exact: true }).click();
		const clear = page.getByRole('button', { name: 'Clear project' });
		const projectIcon = clear.locator('.ash-chat-input-project-pill-icon');
		const closeIcon = clear.locator('.ash-icon-close-large');
		await page.mouse.move(0, 0);
		await expect(projectIcon).toBeVisible();
		await expect(pill).toHaveCSS('background-color', transparent);
		await expect(picker).toHaveCSS('background-color', transparent);
		await expect(clear).toHaveCSS('background-color', transparent);
		const selected = await spacing();
		expect(selected.x).toBe(before.x);
		await expect(label).toHaveText('Notes');
		expect((await label.boundingBox())!.x - icon.x - icon.width).toBe(6);
		await label.hover();
		await expect(projectIcon).toBeVisible();
		await expect(closeIcon).toBeHidden();
		await expect(picker).toHaveCSS('background-color', hoverBackground);
		await expect(clear).toHaveCSS('background-color', transparent);
		expect(await spacing()).toEqual(selected);
		expect(await projectIcon.boundingBox()).toEqual(icon);
		expect(await clear.boundingBox()).toEqual(centered(28));
		await clear.hover();
		await expect(projectIcon).toBeHidden();
		await expect(closeIcon).toBeVisible();
		await expect(pill).toHaveCSS('background-color', transparent);
		await expect(picker).toHaveCSS('background-color', hoverBackground);
		await expect(clear).toHaveCSS('background-color', transparent);
		await expect(closeIcon).toHaveCSS('background-color', transparent);
		expect(await closeIcon.boundingBox()).toEqual(icon);
		expect(await spacing()).toEqual(selected);
		await page.mouse.move(0, 0);
		await expect(projectIcon).toBeVisible();
		await expect(picker).toHaveCSS('background-color', transparent);
		await picker.press('Shift+Tab');
		await expect(clear).toBeFocused();
		await expect(closeIcon).toBeVisible();
		expect(await closeIcon.boundingBox()).toEqual(icon);
		await page.keyboard.press('Enter');
		await expect(clear).toBeHidden();
		await expect(picker).toBeFocused();
		await expect(label).toBeHidden();
		expect(await spacing()).toEqual(before);
	});

	test('Agent Window keeps Stop task independent of voice chat and dictation during generation', async () => {
		const { page } = browserTests;
		await page.goto('/chatInput.html?inlineCode&compact&agentScreenshot&voiceInput&dictation');
		await page.evaluate(() => window.ashChatInputIntegration.setRunning(true));
		const form = page.locator('.ash-chat-input-container');
		const stop = form.getByRole('button', { name: 'Stop task', exact: true });
		const voice = form.getByRole('button', { name: 'Voice chat', exact: true });
		await expect(stop).toBeEnabled();
		await voice.click();
		const endCall = form.getByRole('button', { name: 'Stop voice chat', exact: true });
		await expect(endCall).toBeVisible();
		await expect(stop).toBeEnabled();
		await endCall.click();
		await expect(voice).toBeEnabled();
		await form.getByRole('button', { name: 'Dictate message', exact: true }).click();
		const cancel = form.getByRole('button', { name: 'Cancel dictation', exact: true });
		await expect(cancel).toBeVisible();
		await expect(stop).toBeEnabled();
		await cancel.click();
		await expect(voice).toBeEnabled();
		expect(await page.evaluate(() => window.ashChatInputIntegration.queueState())).toEqual([]);
	});

	test('Agent Window microphone starts dictation only on primary activation', async () => {
		const { page } = browserTests;
		await page.goto('/chatInput.html?inlineCode&compact&dictation&agentScreenshot');
		const mic = page.getByRole('button', { name: 'Dictate message', exact: true });
		const cancel = page.getByRole('button', { name: 'Cancel dictation', exact: true });
		await mic.click({ button: 'right' });
		await expect(page.getByRole('meter', { name: 'Microphone input level' })).toBeVisible();
		await expect(cancel).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(mic).toBeFocused();
		await expect.poll(() => page.evaluate(() => window.ashChatInputIntegration.dictationCapture().activeTracks)).toBe(0);
		await mic.click();
		await expect(cancel).toBeVisible();
		await expect(page.getByRole('button', { name: 'Stop dictation', exact: true })).toBeEnabled();
		await cancel.click();
		await expect(mic).toBeEnabled();
	});

	test('Agent Window dictation hover lifts the microphone and opens its cradle without moving the stem', async () => {
		const { page } = browserTests;
		const mic = page.locator('.ash-chat-input-mic-action');
		const capsule = mic.locator('[data-ash-icon-layer="part-capsule"]');
		const cradle = mic.locator('[data-ash-icon-layer="part-cradle"]');
		const stem = mic.locator('[data-ash-icon-layer="part-stem"]');
		const isStill = () => mic.locator('.ash-icon-mic').evaluate(icon => icon.getAnimations({ subtree: true }).length === 0);
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.goto('/chatInput.html?inlineCode&compact&dictation&agentScreenshot');
		await expect(mic).toBeEnabled();
		expect(await isStill()).toBe(true);
		await expect(capsule).toBeHidden();
		const bounds = await mic.boundingBox();
		const icon = await mic.locator('.ash-icon-mic').boundingBox();
		await mic.hover();
		const iterations = await mic.locator('.ash-icon-mic').evaluate(icon => icon.getAnimations({ subtree: true }).map(animation => {
			animation.pause();
			animation.currentTime = 300;
			return animation.effect!.getTiming().iterations;
		}));
		expect(iterations).toEqual([1, 1]);
		expect((await capsule.boundingBox())!.y).toBeLessThan(icon!.y);
		expect((await cradle.boundingBox())!.width).toBeGreaterThan(icon!.width);
		expect(await stem.boundingBox()).toEqual(icon);
		expect(await mic.boundingBox()).toEqual(bounds);
		await mic.locator('.ash-icon-mic').evaluate(icon => {
			for (const animation of icon.getAnimations({ subtree: true })) animation.finish();
		});
		await expect.poll(isStill).toBe(true);
		expect(await capsule.boundingBox()).toEqual(icon);
		await page.mouse.move(0, 0);
		expect(await isStill()).toBe(true);
		await expect(capsule).toBeHidden();
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await mic.hover();
		expect(await isStill()).toBe(true);

		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.goto('/chatInput.html?inlineCode&dictation');
		await mic.hover();
		await expect(capsule).toBeHidden();
		expect(await isStill()).toBe(true);
	});

	test('voice bars ripple from left to right only on Agent Window hover', async () => {
		const { page } = browserTests;
		const voice = page.locator('.ash-chat-input-voice-action');
		const bars = voice.locator('.ash-icon-voice-mode .ash-icon-font-layer');
		const isStill = () => bars.evaluateAll(elements => elements.every(bar => bar.getAnimations().length === 0));
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.goto('/chatInput.html?inlineCode&voiceInput&agentScreenshot');
		await expect(bars).toHaveCount(5);
		expect(await isStill()).toBe(true);
		const bounds = await voice.boundingBox();
		await voice.hover();
		const waves = await bars.evaluateAll(elements => elements.map(bar => {
			const [wave] = bar.getAnimations();
			const timing = wave.effect!.getComputedTiming();
			return { delay: timing.delay, iterations: timing.iterations };
		}));
		expect(waves.every(wave => wave.iterations === 1)).toBe(true);
		for (let i = 1; i < waves.length; i++) expect(waves[i].delay).toBeGreaterThan(waves[i - 1].delay!);
		await expect.poll(isStill).toBe(true);
		await page.mouse.move(0, 0);
		await voice.hover();
		expect(await isStill()).toBe(false);
		expect(await voice.boundingBox()).toEqual(bounds);
		await page.mouse.move(0, 0);
		expect(await isStill()).toBe(true);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await voice.hover();
		expect(await isStill()).toBe(true);

		await page.evaluate(() => window.ashChatInputIntegration.setReduceMotion('off'));
		await page.mouse.move(0, 0);
		await voice.hover();
		expect(await isStill()).toBe(false);
		await page.evaluate(() => window.ashChatInputIntegration.setReduceMotion('on'));
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await expect.poll(isStill).toBe(true);
		await page.goto('/chatInput.html?inlineCode&voiceInput');
		await voice.hover();
		expect(await isStill()).toBe(true);
	});

	test('PR refresh retains focus and spacing; selecting a draft releases the slot', async () => {
		const { page } = browserTests;
		await page.goto('/sessionGitHub.html?inputStack');
		const prs = page.locator('.ash-session-chat-input-prs');
		const input = page.locator('textarea.ash-chat-input-container');
		const link = prs.locator('.ash-session-chat-input-pr').filter({ hasText: 'one #7' });
		await expect(link).toBeVisible();
		await expect(prs).toHaveCSS('margin-bottom', '0px');
		await expect(input).toHaveCSS('margin-top', '8px');
		await link.focus();
		await page.evaluate(() => window.ashSessionGitHub.setAttention('checks'));
		await expect(link).toHaveAccessibleName(/Checks failed/);
		await expect(link).toBeFocused();
		const upper = await prs.boundingBox();
		const lower = await input.boundingBox();
		expect(lower!.y - upper!.y - upper!.height).toBeCloseTo(8, 0);
		await link.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashSessionGitHub.opened)).toEqual(['https://github.com/team/one/pull/7']);
		await link.focus();
		await page.evaluate(() => window.ashSessionGitHub.selectDraft());
		await expect(prs).toBeHidden();
		await expect(input).toBeFocused();
		await expect(input).toHaveCSS('margin-top', '0px');
		await expect(input).toHaveValue('Retained PR draft');
		await page.evaluate(() => window.ashSessionGitHub.dispose());
		await expect(prs).toHaveCount(0);
		await expect(input).toHaveCSS('margin-top', '0px');
	});

	test('the real Sessions composer keeps empty PR and onboarding slots out of its layout', async () => {
		const { page } = browserTests;
		await page.goto('/sessions.html?artifacts');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'New Session', exact: true }).click();
		const stack = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-stack');
		await expect(stack).toBeVisible();
		await stack.locator('[data-action-id="ash.chat.input.attach"] button').click();
		const addMenu = page.getByRole('menu', { name: 'Add content or context', exact: true });
		await expect(addMenu.getByRole('menuitem', { name: 'Search attachments' })).toHaveCount(0);
		await expect(addMenu.getByText('Add to project', { exact: true })).toHaveCount(0);
		await expect(addMenu.getByRole('menuitem', { name: 'Choose project', exact: true })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await page.locator('.ash-sessions-chat-slot.active .ash-sessions-workspace-picker').click();
		const projectSearch = page.getByRole('searchbox', { name: 'Search projects', exact: true });
		await expect(projectSearch).toBeVisible();
		await projectSearch.press('Escape');
		await expect(stack.locator('.ash-session-chat-input-prs')).toBeHidden();
		await expect(stack.locator('.ash-chat-input-notice-slot:visible')).toHaveCount(0);
		const tip = stack.locator('.ash-chat-input-tip');
		await expect(tip).toBeVisible();
		const input = stack.locator('.ash-chat-input-container');
		const tipBounds = (await tip.boundingBox())!;
		const inputBounds = (await input.boundingBox())!;
		expect(inputBounds.y - tipBounds.y - tipBounds.height).toBeCloseTo(8, 0);
		await expect(input).toHaveCSS('border-top-left-radius', '12px');
		const toolbar = tip.getByRole('toolbar', { name: 'Tip actions' });
		const actions = tip.locator('.ash-chat-input-tip-actions');
		const text = tip.locator('.ash-markdown');
		await page.mouse.move(0, 0);
		await input.getByRole('textbox').focus();
		const textBounds = (await text.boundingBox())!;
		const actionsBounds = (await actions.boundingBox())!;
		expect(textBounds.y + textBounds.height / 2).toBeCloseTo(actionsBounds.y + actionsBounds.height / 2, 0);
		await expect(actions).toHaveCSS('opacity', '0');
		await expect(actions).toHaveCSS('pointer-events', 'none');
		await tip.hover();
		await expect(actions).toHaveCSS('opacity', '1');
		await expect(actions).toHaveCSS('pointer-events', 'auto');
		expect(await text.boundingBox()).toEqual(textBounds);
		expect(await input.boundingBox()).toEqual(inputBounds);
		await page.mouse.move(0, 0);
		await expect(actions).toHaveCSS('opacity', '0');
		await tip.focus();
		await expect(actions).toHaveCSS('opacity', '1');
		const previous = toolbar.getByRole('button', { name: 'Previous tip', exact: true });
		await page.keyboard.press('Tab');
		await expect(previous).toBeFocused();
		const next = toolbar.getByRole('button', { name: 'Next tip', exact: true });
		await next.press('Enter');
		await expect(tip).toContainText('Start the message with /plan');
		await expect(next).toBeFocused();
		await next.press('ArrowLeft');
		await expect(previous).toBeFocused();
		await previous.press('Enter');
		await expect(tip).toContainText('Attach text files or images');
		await expect(previous).toBeFocused();
		await input.getByRole('textbox').focus();
		await expect(actions).toHaveCSS('opacity', '0');
		await tip.hover();
		await toolbar.getByRole('button', { name: 'Dismiss tip', exact: true }).click();
		await expect(tip).toHaveCount(0);
		await expect(input).toHaveCSS('margin-top', '0px');
		await stack.screenshot({ path: browserTests.info.outputPath('sessions-input-stack.png') });

		const quickAccess = new QuickAccess(page);
		await quickAccess.runCommand('workbench.action.chat.resetDismissedTips');
		await expect(tip).toContainText('Attach text files or images');
		await tip.click({ button: 'right' });
		const dismissCurrent = page.getByRole('menuitem', { name: 'Dismiss This Tip', exact: true });
		const disableAll = page.getByRole('menuitem', { name: 'Disable All Tips', exact: true });
		await expect(disableAll).toBeVisible();
		await dismissCurrent.click();
		await expect(tip).toHaveCount(0);
		await expect(input.getByRole('textbox')).toBeFocused();

		await quickAccess.runCommand('workbench.action.chat.resetDismissedTips');
		await tip.focus();
		await tip.press('Shift+F10');
		await expect(dismissCurrent).toBeFocused();
		await dismissCurrent.press('ArrowDown');
		await expect(disableAll).toBeFocused();
		await disableAll.press('Enter');
		await expect(tip).toHaveCount(0);
		await quickAccess.runCommand('workbench.action.chat.resetDismissedTips');
		await expect(tip).toHaveCount(0);
	});
});
