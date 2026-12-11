import { expandChatModelList } from './chatModelPicker.js';
import { createServer } from 'node:http';
import type { Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '../../../automation/test.js';
import { Editor } from '../../../automation/editor.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { Workbench } from '../../../automation/workbench.js';
import { seedStorageOnNextLoad } from '../../../automation/storage.js';
import { StorageScope, StorageTarget } from '../../../../src/ash/platform/storage/common/storage.js';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { connectProfile } from './sessionProfileFixture.js';

test.use({ video: 'on' });

test.extend({ openWorkspace: false })('Chat and Code restore their own drafts and window sizes together', { tag: ['@electron-app-server'] }, async ({ application, workbench, reloadWorkbench }) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const chatPage = await workbench.openAgentsWindow('electron');
	await seedStorageOnNextLoad(application, chatPage, { scope: StorageScope.WORKSPACE, id: 'sessions' }, {
		'sessions.layout.activeEntry.chat': { value: 'sessions.show.ashChat', target: StorageTarget.MACHINE },
	});
	await workbench.reloadWindow(chatPage);
	const chatDraft = (page: Page) => page.locator('.ash-native-chat-widget .ash-chat[data-untitled-session-id]');
	const codeDraft = (page: Page) => page.locator('.ash-sessions-chat-slot.active:visible .ash-chat[data-untitled-session-id]');
	const chat = new Editor(chatDraft(chatPage));
	await chat.input.focus();
	await chat.waitForTypeInEditor('Unsent Chat draft');
	const codePage = await new Workbench(chatPage).switchAgentWindowMode('code');
	expect(codePage).not.toBe(chatPage);
	const code = new Editor(codeDraft(codePage));
	await code.input.focus();
	await code.waitForTypeInEditor('Unsent Code draft');
	expect(await chatDraft(chatPage).getAttribute('data-untitled-session-id')).not.toBe(await codeDraft(codePage).getAttribute('data-untitled-session-id'));
	await chat.waitForEditorContents(text => text === 'Unsent Chat draft');
	for (const [page, width] of [[chatPage, 1_010], [codePage, 1_170]] as const) {
		const nativeWindow = await application.browserWindow(page);
		await nativeWindow.evaluate((window, width) => window.setBounds({ width }), width);
		await expect.poll(() => nativeWindow.evaluate(window => window.getBounds().width)).toBe(width);
		await nativeWindow.dispose();
	}
	const restarted = await reloadWorkbench('quit');
	if (!('windows' in restarted.application)) throw new Error('Expected Electron');
	const restored = restarted.application;
	await expect.poll(() => restored.windows().filter(page => page.url().endsWith('/sessions/electron-browser/sessions.html')).length).toBe(2);
	const restoredChat = await restarted.workbench.openAgentsWindow('electron', 'chat');
	const restoredCode = await restarted.workbench.openAgentsWindow('electron', 'code');
	await new Editor(chatDraft(restoredChat)).waitForEditorContents(text => text === 'Unsent Chat draft');
	await new Editor(codeDraft(restoredCode)).waitForEditorContents(text => text === 'Unsent Code draft');
	for (const [page, width] of [[restoredChat, 1_010], [restoredCode, 1_170]] as const) {
		const nativeWindow = await restored.browserWindow(page);
		expect(await nativeWindow.evaluate(window => window.getBounds().width)).toBe(width);
		await nativeWindow.dispose();
	}
});

test('Sessions sidebar hides blank drafts and restores parked content drafts', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ application, target, workbench }, testInfo) => {
	let page = await workbench.openAgentsWindow(target.kind, 'code');
	if (target.kind === 'browser') {
		await expect.poll(() => page.evaluate(() => globalThis.ashWebWorkbenchHost?.api.appServer.getConnectionState())).toBe('ready');
	}
	const active = () => page.locator('.ash-sessions-chat-slot.active:visible :is(.ash-chat,.ash-native-chat):visible');
	const drafts = () => page.locator('.ash-sessions-list:visible [data-item^="untitled:"]');
	const draftRow = () => drafts().getByRole('button', { name: 'New Chat (draft)', exact: true });
	await page.locator('[data-action-id="sessions.newSession"] button').click();
	await expect(drafts()).toHaveCount(0);
	const identity = await active().getAttribute('data-untitled-session-id');
	expect(identity).toBeTruthy();
	let editor = new Editor(active());
	await editor.waitForEditorFocus();
	await page.keyboard.insertText('Keep this unsent sidebar draft');
	await expect(drafts()).toHaveCount(1);
	await expect(draftRow()).toHaveText('New Chat (draft)');
	await expect(editor.input).toBeFocused();

	await page.locator('[data-action-id="sessions.newSession"] button').click();
	await expect(active()).not.toHaveAttribute('data-untitled-session-id', identity!);
	await expect(drafts()).toHaveCount(1);
	await expect(drafts()).toHaveAttribute('data-item', `untitled:${identity}`);
	await draftRow().focus();
	await draftRow().press('Enter');
	await expect(active()).toHaveAttribute('data-untitled-session-id', identity!);
	await new Editor(active()).waitForEditorContents(text => text === 'Keep this unsent sidebar draft');

	page = await workbench.reopenAgentsWindow(application, page);
	if (target.kind === 'browser') {
		await expect.poll(() => page.evaluate(() => globalThis.ashWebWorkbenchHost?.api.appServer.getConnectionState())).toBe('ready');
	}
	await expect(drafts()).toHaveCount(1);
	await expect(drafts()).toHaveAttribute('data-item', `untitled:${identity}`);
	await expect(draftRow()).toHaveText('New Chat (draft)');
	await expect(active()).toHaveAttribute('data-untitled-session-id', identity!);
	await new Editor(active()).waitForEditorContents(text => text === 'Keep this unsent sidebar draft');
	const chatPage = await new Workbench(page).switchAgentWindowMode('chat');
	if (target.kind === 'electron') {
		await expect(chatPage.locator('.ash-chat-navigation-list')).toBeVisible();
		expect(await new Workbench(chatPage).switchAgentWindowMode('code')).toBe(page);
	}
	await expect(drafts()).toHaveCount(1);
	editor = new Editor(active());
	await editor.waitForEditorFocus();
	await page.keyboard.press('ControlOrMeta+A');
	await page.keyboard.press('Backspace');
	await expect(drafts()).toHaveCount(0);
	await expect(editor.input).toBeFocused();
	await page.screenshot({ path: testInfo.outputPath('empty-draft-hidden.png') });
});

for (const locale of ['en', 'zh-CN']) {
	test(`Sessions file preparation and source drafts survive submission and reopen in ${locale}`, { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ application, target, webAppServer, workbench, restartWorkbench, testWorkspace }, testInfo) => {
		test.setTimeout(180_000);
		if (locale === 'zh-CN') {
			await workbench.quickaccess.runCommand('workbench.action.configureLocale');
			const language = workbench.page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
			await language.fill('简体中文');
			await language.press('Enter');
			({ application, workbench } = await restartWorkbench());
		}
		const copy = locale === 'zh-CN'
			? { code: '代码', picker: '选择聊天模型', auto: '自动', enable: '启用', open: '打开 draft-source.txt', addContext: '添加上下文', attachments: '搜索附件' }
			: { code: 'Code', picker: 'Choose a chat model', auto: 'Auto', enable: 'Enable', open: 'Open draft-source.txt', addContext: 'Add context', attachments: 'Search attachments' };
		const provider = 'custom-sessions-draft-fixture';
		const model = { provider, model: 'sessions-draft-model' };
		const requests: unknown[] = [];
		const server = createServer(async (request, response) => {
			if (request.method === 'GET') {
				response.writeHead(200, { 'content-type': 'application/json' });
				response.end(JSON.stringify({ data: [{ id: model.model }] }));
				return;
			}
			const chunks: Buffer[] = [];
			for await (const chunk of request) chunks.push(Buffer.from(chunk));
			requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
			response.writeHead(200, { 'content-type': 'text/event-stream' });
			response.end('data: {"id":"draft-fixture","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Synthetic attachment received"},"finish_reason":null}]}\n\ndata: {"id":"draft-fixture","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		// Keep the fixture connection in a stable realm while the product navigates and reopens.
		let control: Page | undefined;
		let connection: Awaited<ReturnType<typeof connectProfile>> | undefined;
		try {
			if (target.kind === 'browser') {
				control = await workbench.page.context().newPage();
				await control.goto(workbench.page.url(), { waitUntil: 'domcontentloaded' });
			}
			connection = await connectProfile(application, webAppServer, testWorkspace.directory, control ?? workbench.page);
			const { client } = connection;
			const address = server.address();
			if (!address || typeof address === 'string') throw new Error('Missing fixture port');
			const config = await client.request(APP_SERVER_METHODS['config/read'], {});
			await client.request(APP_SERVER_METHODS['provider/configure'], { commandId: 'draft-provider', expectedRevision: config.revision, config: { connection: provider, provider, baseUrl: `http://127.0.0.1:${address.port}/v1`, custom: { name: 'Isolated draft fixture', protocol: 'chatCompletions', order: 0, contextWindow: 272_000 }, modelContext: { [model.model]: { contextWindow: 272_000 } } } });
			await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: provider, apiKey: 'synthetic-fixture-key' });
			await workbench.settingsEditor.openUserSettingsUI();
			await workbench.settingsEditor.selectGroup('agents');
			await workbench.settingsEditor.selectCategory('models');
			const enabled = workbench.page.getByRole('switch', { name: `${copy.enable} ${model.model}`, exact: true });
			if (!await enabled.isChecked()) await enabled.press('Space');
			await expect(enabled).toBeChecked();
			await workbench.page.locator('.ash-modal-editor-close').click();
			let page = await workbench.openAgentsWindow(target.kind, 'code');
			await page.locator('[data-action-id="sessions.newSession"] button').click();
			const active = () => page.locator('.ash-sessions-chat-slot.active:visible .ash-chat');
			await active().locator('.ash-chat-input-model-action').press('ArrowDown');
			const picker = page.getByRole('dialog', { name: copy.picker, exact: true });
			await expandChatModelList(picker);
			const automatic = picker.getByRole('switch', { name: copy.auto, exact: true });
			if (await automatic.isChecked()) await automatic.press('Space');
			const search = picker.getByRole('searchbox').or(picker.getByRole('combobox'));
			await search.fill(model.model);
			await expect(picker.getByRole('menuitemradio')).toHaveCount(1);
			await search.press('Enter');
			const marker = 'sessions_attachment_snapshot_20261012';
			// Submit in the paste task, before FileReader can finish. This exercises the
			// real form entry, asynchronous file read and backend acceptance without stubbing a service.
			const delivered = await active().locator('.ash-chat-input-container').evaluate((form, marker) => {
				const transfer = new DataTransfer();
				transfer.items.add(new File([marker], 'pasted-source.txt', { type: 'text/plain' }));
				const paste = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer });
				form.dispatchEvent(paste);
				const submit = new Event('submit', { bubbles: true, cancelable: true });
				form.dispatchEvent(submit);
				return { paste: paste.defaultPrevented, submit: submit.defaultPrevented };
			}, marker);
			expect(delivered).toEqual({ paste: true, submit: true });
			await expect(active()).toHaveAttribute('data-thread-id', /.+/u);
			const sessionId = await active().getAttribute('data-session-id');
			const threadId = await active().getAttribute('data-thread-id');
			if (!sessionId || !threadId) throw new Error('Missing accepted conversation identity');
			const read = async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId })).thread;
			await expect.poll(async () => (await read()).turns.at(-1)?.status).toBe('completed');
			const accepted = await read();
			expect(accepted.turns.flatMap(turn => turn.items).filter(item => item.type === 'userContext').map(item => ({ name: item.name, content: item.content }))).toEqual([{ name: 'pasted-source.txt', content: marker }]);
			expect(requests.some(request => JSON.stringify(request).includes(marker))).toBe(true);
			await expect(active().locator('.ash-chat-input-attachment-item')).toHaveCount(0);
			await testInfo.attach('accepted-thread', { body: JSON.stringify(accepted, null, 2), contentType: 'application/json' });
			await writeFile(testInfo.outputPath('model-requests.json'), JSON.stringify(requests, null, 2));

			await writeFile(join(testWorkspace.directory, 'draft-source.txt'), 'original draft source snapshot\n');
			await page.locator('[data-action-id="sessions.newSession"] button').click();
			const commands = new QuickAccess(page);
			await commands.open('draft-source.txt');
			await commands.select('draft-source.txt');
			await new Editor(page.locator('[data-part="editor"]')).waitForEditorContents(text => text.trimEnd() === 'original draft source snapshot');
			await active().getByRole('button', { name: copy.addContext, exact: true }).click();
			const attachments = page.getByRole('dialog', { name: copy.attachments, exact: true });
			await expect(attachments).toBeVisible();
			await attachments.getByRole('combobox').fill('draft-source.txt');
			await expect(attachments.getByRole('option')).toHaveCount(1);
			await attachments.getByRole('combobox').press('Enter');
			const source = () => active().getByRole('button', { name: copy.open, exact: true });
			await expect(source()).toBeVisible();
			await source().hover();
			await expect(page.locator('.ash-hover')).toContainText('draft-source.txt');
			const sourceUri = (await page.locator('.ash-hover').innerText()).trim();
			await page.mouse.move(0, 0);
			const editor = new Editor(active());
			await editor.waitForEditorFocus();
			await page.keyboard.insertText('Keep this source draft');
			const identity = await active().getAttribute('data-untitled-session-id');
			page = await workbench.reopenAgentsWindow(application, page);
			await page.locator('.ash-window-mode-control').getByRole('button', { name: copy.code, exact: true }).click();
			await expect(active()).toHaveAttribute('data-untitled-session-id', identity!);
			await expect(source()).toBeVisible();
			await source().hover();
			await expect(page.locator('.ash-hover')).toContainText(sourceUri);
			await page.mouse.move(0, 0);
			await new Editor(active()).waitForEditorContents(text => text.endsWith('Keep this source draft'));
			await page.screenshot({ path: testInfo.outputPath('restored-source-draft.png') });
		} finally {
			await connection?.close();
			await control?.close();
			server.closeAllConnections();
			await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
		}
	});
}
