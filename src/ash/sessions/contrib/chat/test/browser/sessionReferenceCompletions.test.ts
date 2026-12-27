import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import type { } from '../../../../../../../test/fixtures/browser/sessions.page.js';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';

suite('Session reference completions', () => {
	const browser = useBrowserTests();

	for (const mode of ['Chat', 'Code']) {
		async function openComposer(extra = '') {
			const { page } = browser;
			await page.goto(`/sessions.html?multiHost&sideThreads&sessionMode=${mode.toLowerCase()}&locale=zh-CN${extra}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			if (mode === 'Code') await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
			const slot = page.locator('.ash-sessions-chat-slot.active');
			const form = slot.locator('.ash-chat-input-container');
			const input = form.getByRole('textbox');
			const panel = form.locator('.stanza-editor-completion.visible');
			const options = panel.getByRole('option');
			const metrics = async () => {
				await expect(panel).toBeVisible();
				return panel.evaluate(element => {
					const anchor = element.closest('form')!.getBoundingClientRect();
					const box = element.getBoundingClientRect();
					const leading = element.querySelector('.stanza-editor-completion-icon, .stanza-editor-completion-label')!;
					return {
						width: box.width === anchor.width, gap: Math.round(anchor.top - box.bottom),
						radius: getComputedStyle(element).borderRadius, padding: getComputedStyle(element).paddingBlock,
						row: leading.parentElement!.getBoundingClientRect().height, inset: leading.getBoundingClientRect().left - box.left,
					};
				});
			};
			return { page, slot, form, input, panel, options, metrics };
		}

		test(`${mode} uses the slash panel for references, command arguments and host skills`, async () => {
			const { page, slot, form, input, panel, options, metrics } = await openComposer('&scenes&sideChatHostSwitch');
			const tip = slot.locator('.ash-chat-input-tip');
			const heading = slot.locator('.ash-sessions-native-chat-welcome-heading');
			await expect(tip).toBeVisible();
			if (mode === 'Chat') await expect(heading).toBeVisible();
			await input.pressSequentially('/');
			const slash = await metrics();
			await input.press('Escape');
			for (const [trigger, label] of [['@', 'Follow-up chat'], ['#', '#session'], ['/theme ', '珊瑚浅海']] as const) {
				await input.press('ControlOrMeta+a');
				await input.pressSequentially(trigger);
				await expect(options.filter({ hasText: label })).toBeVisible();
				expect(await metrics()).toEqual(slash);
				await input.press('Escape');
			}
			await input.press('ControlOrMeta+a');
			await page.waitForFunction(() => performance.getEntriesByName('code/didCreateWorkbenchContribution/4/workbench.contrib.agentHostInputCompletions').length > 0);
			const anchor = await form.boundingBox();
			await input.pressSequentially('$');
			await expect(options.locator('.stanza-editor-completion-label')).toHaveText(['$host-a-skill']);
			await expect(options.locator('.stanza-editor-completion-kind')).toBeHidden();
			await expect(options).toHaveAttribute('aria-selected', 'false');
			expect(await metrics()).toEqual(slash);
			await expect(tip).toBeHidden();
			await expect(heading).toBeHidden();
			expect(await form.boundingBox()).toEqual(anchor);
			await input.press('ArrowDown');
			await expect(panel.locator('.focused')).toContainText('$host-a-skill');
			await input.press('Enter');
			await expect(panel).toBeHidden();
			await expect(tip).toBeVisible();
			if (mode === 'Chat') await expect(heading).toBeVisible();
			await input.pressSequentially('example');
			await input.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions)).toMatchObject([{
				host: 'Host A', text: '$host-a-skill example',
				skills: [{ id: { source: 'Host A', name: 'host-a-skill' }, version: { type: 'pinnedDigest', digest: 'host-a-skill' } }],
			}]);
		});

		test(`${mode} shares the slash panel with session and attachment suggestions when the workspace is unavailable`, async () => {
			const { page, form, input, panel, options, metrics } = await openComposer();
			await input.pressSequentially('/');
			const slash = await metrics();
			expect(slash).toEqual({ width: true, gap: 8, radius: '12px', padding: '4px', row: 32, inset: 13 });
			await input.press('Escape');
			await input.press('ControlOrMeta+a');
			await input.pressSequentially('#session:');
			await expect(options).toHaveCount(2);
			expect(await metrics()).toEqual(slash);
			await expect(panel.locator('.focused')).toHaveCount(0);
			await input.press('Enter');
			await expect(options).toHaveCount(2);
			await input.pressSequentially('Foll');
			await expect(options).toHaveCount(1);
			await input.press('Enter');
			await expect(form.getByRole('button', { name: '打开 Follow-up chat', exact: true })).toBeVisible();
			await input.pressSequentially(' #a');
			await expect(options.filter({ hasText: 'Follow-up chat' })).toBeVisible();
			await input.pressSequentially('ttachment:');
			await expect(options).toHaveCount(1);
			await expect(panel.locator('.focused')).toHaveCount(0);
			expect(await metrics()).toEqual(slash);
			await input.pressSequentially('fol');
			await expect(panel.locator('.focused')).toContainText('Follow-up chat');
			await expect(panel.locator('.stanza-editor-completion-kind')).toBeHidden();
			expect(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions)).toHaveLength(0);
		});
	}

	test('offers conversations from the selected host in an unsent Code draft', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sideThreads&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(async () => {
			const fixture = window.ashSessionsIntegration.multiHost!;
			await fixture.open('Host A');
			await fixture.open('Host B', true);
		});
		const composer = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor');
		const input = composer.getByRole('textbox');
		await input.pressSequentially('@');
		const conversations = composer.getByRole('option').and(composer.locator('[aria-description="会话"]'));
		await expect(conversations.filter({ hasText: 'Host B' })).toHaveCount(2);
		await expect(conversations.filter({ hasText: 'Host A' })).toHaveCount(0);
		await input.pressSequentially('Foll');
		await expect(conversations).toHaveCount(1);
		await input.press('Enter');
		await expect(composer.getByRole('button', { name: '打开 Follow-up chat', exact: true })).toBeVisible();
		expect(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions)).toHaveLength(0);
	});

	test('filters the host catalog and attaches the selected conversation with the keyboard', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sideThreads&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const firstCall = await page.evaluate(async () => {
			const fixture = window.ashSessionsIntegration.multiHost!;
			await fixture.open('Host A');
			return fixture.calls.length;
		});
		const composer = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor');
		const input = composer.getByRole('textbox');
		const options = composer.getByRole('listbox').getByRole('option');
		const content = composer.locator('.view-lines');
		await input.pressSequentially('Review #sess');
		await expect(options).toHaveCount(2);
		await expect(options.filter({ hasText: '当前会话' })).toHaveCount(1);
		await expect(options.filter({ hasText: 'Host B' })).toHaveCount(0);
		await input.pressSequentially('ion:Foll');
		await expect(options).toHaveCount(1);
		await expect(options.first()).toContainText('Follow-up chat');
		await input.press('Escape');
		await expect(options).toHaveCount(0);
		await expect(content).toHaveText('Review #session:Foll');

		await input.press('ControlOrMeta+a');
		await input.pressSequentially('Review @Foll');
		await expect(options).toHaveCount(1);
		await expect(options.first()).toHaveAccessibleDescription('会话');
		await expect(options.first()).toContainText('Follow-up chat');
		await input.press('Enter');
		const attachment = composer.getByRole('button', { name: '打开 Follow-up chat', exact: true });
		await expect(attachment).toBeVisible();
		await expect(input).toBeFocused();
		expect(await page.evaluate(start => window.ashSessionsIntegration.multiHost!.calls.slice(start).filter(call => call.method === 'read' && call.threadId === 'side'), firstCall)).toEqual([
			{ host: 'Host A', method: 'read', sessionId: 'same', threadId: 'side' },
		]);
		await input.press('ControlOrMeta+z');
		await expect(attachment).toHaveCount(0);
		await expect(content).toHaveText('Review @Foll');
		await input.press('ControlOrMeta+Shift+z');
		await expect(attachment).toBeVisible();
		await input.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions)).toMatchObject([{
			host: 'Host A',
			contexts: [{ name: 'Follow-up chat', chatReference: { sessionId: 'same', threadId: 'side' } }],
		}]);
	});
});
