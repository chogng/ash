import { expect, test } from '../../../automation/test.js';
import { Editor } from '../../../automation/editor.js';
import { Workbench } from '../../../automation/workbench.js';
import type { Page } from '@playwright/test';
import { expandChatModelList } from './chatModelPicker.js';

async function openCollaboration(page: Page): Promise<void> {
	await page.locator('[data-action-id="sessions.activity.more"] button').click();
	await page.getByRole('menuitemradio', { name: 'Collab', exact: true }).click();
}

test('Code shows its model and effort inside the input', async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const code = page.locator('.ash-sessions-chat-input:visible');
	const codeCard = code.locator('.ash-chat-input-container');
	const codeActions = codeCard.getByRole('toolbar', { name: 'Chat input actions', exact: true });
	const codeModel = codeActions.locator('.ash-chat-input-model-action');
	const codeDictation = codeActions.getByRole('button', { name: 'Dictate message', exact: true });
	await expect(code.locator('.ash-chat-input-model-action')).toHaveCount(1);
	await expect(codeModel).toBeVisible();
	await expect(codeDictation).toBeVisible();
	await expect(code.locator('.ash-chat-input-footer').getByRole('button', { name: /^Permissions:/u })).toBeVisible();
	const picker = page.getByRole('dialog', { name: 'Choose a chat model', exact: true });
	await codeModel.press('ArrowDown');
	await expect(picker).toBeVisible();
	if (target.appServerMode === 'required') {
		await expandChatModelList(picker);
		await picker.getByRole('menuitemradio', { name: 'Luna 6', exact: true }).press('Enter');
		await expect(picker.getByRole('slider', { name: 'Effort', exact: true })).toBeVisible();
	}
	await page.keyboard.press('Escape');
	await expect(picker).toBeHidden();
	await expect(codeModel).toBeFocused();
	if (target.appServerMode === 'required') {
		await expect(codeModel).toContainText('Luna 6');
		await expect(codeModel.locator('.ash-chat-input-model-effort')).toBeVisible();
	}
	await expect.poll(async () => {
		const [modelBounds, dictationBounds] = await Promise.all([
			codeActions.locator('.ash-chat-model-picker-control').boundingBox(),
			codeDictation.boundingBox(),
		]);
		if (!modelBounds || !dictationBounds) return undefined;
		const modelCenter = modelBounds.y + modelBounds.height / 2;
		const dictationCenter = dictationBounds.y + dictationBounds.height / 2;
		return {
			beforeDictation: modelBounds.x + modelBounds.width <= dictationBounds.x,
			sameRow: Math.abs(modelCenter - dictationCenter) < 1,
		};
	}).toEqual({ beforeDictation: true, sameRow: true });
	await code.screenshot({ path: testInfo.outputPath('code-inline-model-picker.png') });
});

test('Chat shares input operations with model settings on the right and no mode picker', async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await openCollaboration(page);
	const composer = page.locator('.ash-sessions-native-chat-input');
	const card = composer.locator('.ash-chat-input-container');
	const editor = new Editor(card);
	const actions = card.getByRole('toolbar', { name: 'Chat input actions', exact: true });
	const model = actions.locator('.ash-chat-input-model-action');
	await expect(card).toBeVisible();
	await expect(card.locator('.stanza-editor-placeholder-text:visible')).toHaveCount(0);
	await expect(composer.locator('[data-action-id="ash.chat.input.agent"]')).toHaveCount(0);
	await expect(composer.getByRole('button', { name: /^Permissions:/u })).toHaveCount(0);
	await expect(card.locator('[data-action-id="ash.chat.input.model"]')).toHaveCount(1);
	await expect(actions.locator('[data-action-id="ash.chat.input.attach"] button')).toHaveAccessibleName('Add context');
	await expect(actions.locator('[data-action-id="ash.chat.input.voice"] button')).toBeDisabled();
	await expect(model).toBeVisible();
	await model.focus();
	await page.keyboard.press('ArrowDown');
	const picker = page.getByRole('dialog', { name: 'Choose a chat model', exact: true });
	await expect(picker).toBeVisible();
	if (target.appServerMode === 'required') {
		const automatic = picker.getByRole('switch', { name: 'Auto', exact: true });
		if (await automatic.isChecked()) { await automatic.press('Space'); }
		const search = picker.getByRole('combobox');
		await search.fill('Luna');
		await expect(picker.getByRole('menuitemradio')).toHaveCount(1);
		const selectedModelName = await picker.getByRole('menuitemradio').locator('.ash-icon-label-text').innerText();
		await search.press('Enter');
		await expect(model).toHaveText(selectedModelName);
	}
	await page.keyboard.press('Escape');
	await expect(picker).toBeHidden();
	await expect(model).toBeFocused();
	await editor.input.focus();
	await page.keyboard.insertText('Prepare a presentation');
	await expect(actions.locator('[data-action-id="ash.chat.input.send"] button')).toBeEnabled();
	await expect(model).toBeVisible();
	await page.keyboard.press('Alt+F1');
	const help = page.locator('.ash-accessible-view-content');
	await expect(help).toHaveValue(/Enter sends; Shift\+Enter inserts a line/u);
	await page.keyboard.press('Escape');
	await editor.waitForEditorFocus();
});

test('Chat input toolbar and help use the Chinese display language', async ({ target, workbench, restartWorkbench }) => {
	await workbench.quickaccess.runCommand('workbench.action.configureLocale');
	const language = workbench.page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
	await language.fill('简体中文');
	await language.press('Enter');
	const restarted = await restartWorkbench();
	const page = await restarted.workbench.openAgentsWindow(target.kind);
	await openCollaboration(page);
	const composer = page.locator('.ash-sessions-native-chat-input');
	await expect(composer.getByRole('toolbar', { name: '聊天输入操作', exact: true })).toBeVisible();
	const editor = new Editor(composer);
	await editor.input.focus();
	await editor.waitForEditorFocus();
	await page.keyboard.insertText('中文输入帮助');
	const send = composer.locator('[data-action-id="ash.chat.input.send"] button');
	await send.focus();
	await page.keyboard.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/模型选择器位于卡片右侧/u);
	await page.keyboard.press('Escape');
	await editor.waitForEditorFocus();
});

test('Chat retains its draft and attachments when visiting Code and reopening', async ({ application, target, workbench }) => {
	let page = await workbench.openAgentsWindow(target.kind);
	await openCollaboration(page);
	const conversation = page.locator('[data-part="sessions"]');
	await expect(conversation.locator('.ash-native-chat')).toBeVisible();
	await expect(conversation.locator('.ash-chat')).toHaveCount(0);
	const editor = new Editor(conversation);
	await editor.input.focus();
	await editor.waitForEditorFocus();
	await page.keyboard.insertText('Prepare a presentation');
	const chatInput = await editor.input.elementHandle();
	const composer = conversation.locator('.ash-sessions-native-chat-input');
	await composer.getByRole('button', { name: 'Add context', exact: true }).click();
	const [upload] = await Promise.all([
		page.waitForEvent('filechooser'),
		page.getByRole('menuitem', { name: 'Upload or add files', exact: true }).click(),
	]);
	await upload.setFiles({ name: 'brief.txt', mimeType: 'text/plain', buffer: Buffer.from('Presentation brief') });
	await expect(composer.locator('.ash-chat-code-reference')).toHaveText('brief.txt');
	const identity = await conversation.locator('.ash-native-chat').getAttribute('data-untitled-session-id');
	const codePage = await new Workbench(page).switchAgentWindowMode('code');
	const code = codePage.locator('[data-part="sessions"] .ash-chat[data-untitled-session-id]');
	await expect(code).toBeVisible();
	await expect(code).toHaveAttribute('data-untitled-session-id', identity!);
	await expect(code.locator('.ash-chat-code-reference')).toHaveText('brief.txt');
	expect(await new Workbench(codePage).switchAgentWindowMode('chat')).toBe(page);
	await openCollaboration(page);
	await expect(conversation.locator('.ash-native-chat')).toBeVisible();
	await editor.input.focus();
	await page.keyboard.press('End');
	await page.keyboard.insertText(' with speaker notes');
	await expect(editor.lines).toContainText('with speaker notes');
	await expect(editor.lines).toContainText('Prepare a presentation');
	await expect(editor.lines).toContainText('with speaker notes');
	await expect(composer.locator('.ash-chat-code-reference')).toHaveText('brief.txt');
	expect(await editor.input.evaluate((input, previous) => input === previous, chatInput)).toBe(true);
	await expect(page.locator('[data-part="sidebar"] [data-view-container-id="ash.collaboration"]')).toBeVisible();
	await editor.input.focus();
	await page.keyboard.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/attach files|attachments/i);
	await page.keyboard.press('Escape');
	await editor.waitForEditorFocus();
	await chatInput?.dispose();
	page = await workbench.reopenAgentsWindow(application, page);
	await expect(page.locator('[data-part="sessions"] .ash-native-chat')).toBeVisible();
	const restored = new Editor(page.locator('[data-part="sessions"]'));
	await expect(restored.lines).toContainText('Prepare a presentation');
	await expect(restored.lines).toContainText('with speaker notes');
	await expect(page.locator('.ash-sessions-native-chat-input .ash-chat-code-reference')).toHaveText('brief.txt');
});
