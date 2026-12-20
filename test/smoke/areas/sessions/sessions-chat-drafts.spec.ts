import { expandChatModelList } from './chatModelPicker.js';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { Page } from '@playwright/test';
import type { BaseWindow, OpenDialogOptions } from 'electron';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '../../../automation/test.js';
import { Editor } from '../../../automation/editor.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { Workbench } from '../../../automation/workbench.js';
import { readUserSettings, writeUserSettings } from '../../../automation/settings.js';
import { seedStorageOnNextLoad } from '../../../automation/storage.js';
import { StorageScope, StorageTarget } from '../../../../src/ash/platform/storage/common/storage.js';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { connectProfile } from './sessionProfileFixture.js';

test.use({ video: 'on' });

test('Chat search only lists unsent input after leaving the conversation', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ workbench }) => {
	const page = await workbench.openAgentsWindow('electron', 'chat');
	const create = page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'New Chat', exact: true });
	const chat = page.locator('.ash-native-chat-widget .ash-chat[data-untitled-session-id]');
	const editor = new Editor(chat);
	const search = page.locator('[data-action-id="sessions.search"] button');
	const dialog = page.getByRole('dialog', { name: 'Search', exact: true });
	const drafts = dialog.locator('[role="option"][data-list-id^="draft:"]');
	await create.click();
	await create.click();
	const id = await chat.getAttribute('data-untitled-session-id');
	await editor.input.focus();
	await editor.waitForTypeInEditor('Keep this Chat draft');
	await search.click();
	await expect(dialog).toBeVisible();
	await expect(drafts).toHaveCount(0);
	await page.keyboard.press('Escape');
	await create.click();
	await expect(chat).not.toHaveAttribute('data-untitled-session-id', id!);
	await search.click();
	await expect(drafts).toHaveCount(1);
	await expect(drafts).toHaveAttribute('data-list-id', `draft:${id}`);
	await drafts.click();
	await editor.waitForEditorContents(text => text === 'Keep this Chat draft');
	await editor.input.focus();
	await page.keyboard.press('ControlOrMeta+A');
	await page.keyboard.press('Backspace');
	await editor.waitForEditorContents(text => text === '');
	await create.click();
	await search.click();
	await expect(dialog).toBeVisible();
	await expect(drafts).toHaveCount(0);
});

test('Chat and Code open file and folder choosers directly and keep their own attachments', { tag: ['@electron-ui'] }, async ({ application, workbench }, testInfo) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const page = await workbench.openAgentsWindow('electron', 'chat');
	const agents = new Workbench(page);
	const chat = page.locator('.ash-native-chat-widget:visible');
	const code = page.locator('.ash-sessions-chat-slot.active:visible .ash-chat:visible');
	const attach = async (composer: typeof chat, name: string, ...moreFolders: string[]) => {
		const folders = [name, ...moreFolders];
		const paths = folders.map(folder => testInfo.outputPath(folder));
		await Promise.all(paths.map(path => mkdir(path)));
		const add = composer.getByRole('button', { name: 'Add context', exact: true });
		await add.click();
		const chooser = page.waitForEvent('filechooser');
		await page.getByRole('menuitem', { name: 'Upload', exact: true }).click();
		const file = testInfo.outputPath(name + '.txt');
		await writeFile(file, '');
		await (await chooser).setFiles(file);
		await expect(composer.locator('.ash-chat-code-reference')).toHaveText(name + '.txt');
		await composer.getByRole('button', { name: 'Open ' + name + '.txt', exact: true }).hover();
		await expect(page.locator('.ash-hover')).toContainText('file:///');
		await page.mouse.move(0, 0);
		const original = await application.evaluateHandle(({ dialog }) => dialog.showOpenDialog);
		try {
			await application.evaluate(({ dialog }, filePaths) => {
				dialog.showOpenDialog = async (owner: BaseWindow | OpenDialogOptions, options?: OpenDialogOptions) => {
					const request = options ?? owner;
					if (!('properties' in request) || !request.properties?.includes('openDirectory') || request.properties.includes('openFile') || !request.properties.includes('multiSelections')) {
						throw new Error('Expected a folder-only picker with multiple selection');
					}
					return { canceled: false, filePaths };
				};
			}, paths);
			await add.click();
			await page.getByRole('menuitem', { name: 'Add folder', exact: true }).click();
			await expect(page.getByRole('dialog').getByRole('combobox')).toHaveCount(0);
			await expect(composer.locator('.ash-chat-code-reference')).toHaveText([name + '.txt', ...folders]);
		} finally {
			await application.evaluate(({ dialog }, saved) => { dialog.showOpenDialog = saved; }, original);
			await original.dispose();
		}
	};
	await attach(chat, 'brief', 'ideas');
	await agents.switchAgentWindowMode('code');
	await attach(code, 'notes');
	await agents.switchAgentWindowMode('chat');
	await expect(chat.locator('.ash-chat-code-reference')).toHaveText(['brief.txt', 'brief', 'ideas']);
	await agents.switchAgentWindowMode('code');
	await expect(code.locator('.ash-chat-code-reference')).toHaveText(['notes.txt', 'notes']);
});

test('Chat keeps the unsent draft when selecting and clearing a project beside attachments', { tag: ['@electron-app-server'] }, async ({ application, testWorkspace, workbench }) => {
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const name = 'Research notes';
		await connection.client.request(APP_SERVER_METHODS['project/create'], {
			commandId: randomUUID(), projectId: randomUUID(), name, description: '', materials: [], scope: 'chat',
		});
		const page = await workbench.openAgentsWindow('electron', 'chat');
		const draft = page.locator('.ash-native-chat-widget .ash-chat[data-untitled-session-id]');
		const editor = new Editor(draft);
		await editor.input.focus();
		await editor.waitForTypeInEditor('Keep this draft');
		const attachments = draft.locator('.ash-chat-input-container .ash-chat-input-attachment-toolbar');
		const picker = attachments.getByRole('button', { name: 'Project', exact: true });
		await picker.press('ArrowDown');
		const menu = page.locator('.ash-context-view-below').filter({ has: page.getByRole('searchbox', { name: 'Project', exact: true }) });
		await menu.getByRole('menuitemradio', { name, exact: true }).press('Enter');
		await expect(attachments.getByRole('button', { name: `Project: ${name}`, exact: true })).toBeFocused();
		await expect(draft.locator('.ash-chat-input-footer')).toBeHidden();
		await attachments.getByRole('button', { name: 'Clear project', exact: true }).press('Enter');
		await expect(picker).toBeFocused();
		await editor.waitForEditorContents(text => text === 'Keep this draft');
	} finally {
		await connection.close();
	}
});

test.extend({ openWorkspace: false })('Chat and Code restore their own drafts in one Agent Window', { tag: ['@electron-app-server'] }, async ({ application, workbench, reloadWorkbench }) => {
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
	expect(codePage).toBe(chatPage);
	const code = new Editor(codeDraft(codePage));
	await code.input.focus();
	await code.waitForTypeInEditor('Unsent Code draft');
	const codeId = await codeDraft(codePage).getAttribute('data-untitled-session-id');
	await new Workbench(codePage).switchAgentWindowMode('chat');
	expect(await chatDraft(chatPage).getAttribute('data-untitled-session-id')).not.toBe(codeId);
	await chat.waitForEditorContents(text => text === 'Unsent Chat draft');
	const nativeWindow = await application.browserWindow(chatPage);
	await nativeWindow.evaluate(window => window.setBounds({ width: 1_170 }));
	await expect.poll(() => nativeWindow.evaluate(window => window.getBounds().width)).toBe(1_170);
	await nativeWindow.dispose();
	const restarted = await reloadWorkbench('quit');
	if (!('windows' in restarted.application)) throw new Error('Expected Electron');
	const restored = restarted.application;
	await expect.poll(() => restored.windows().filter(page => page.url().endsWith('/sessions/electron-browser/sessions.html')).length).toBe(1);
	const restoredChat = await restarted.workbench.openAgentsWindow('electron', 'chat');
	await new Editor(chatDraft(restoredChat)).waitForEditorContents(text => text === 'Unsent Chat draft');
	const restoredCode = await new Workbench(restoredChat).switchAgentWindowMode('code');
	await expect(codeDraft(restoredCode)).toHaveAttribute('data-untitled-session-id', codeId!);
	await new Editor(codeDraft(restoredCode)).waitForEditorContents(text => text === 'Unsent Code draft');
	const restoredWindow = await restored.browserWindow(restoredCode);
	expect(await restoredWindow.evaluate(window => window.getBounds().width)).toBe(1_170);
	await restoredWindow.dispose();
});

test('Code sidebar stays clear while Search restores unsent drafts', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ application, target, workbench }, testInfo) => {
	let page = await workbench.openAgentsWindow(target.kind, 'code');
	if (target.kind === 'browser') {
		await expect.poll(() => page.evaluate(() => globalThis.ashWebWorkbenchHost?.api.appServer.getConnectionState())).toBe('ready');
	}
	const active = () => page.locator('.ash-sessions-chat-slot.active:visible :is(.ash-chat,.ash-native-chat):visible');
	const drafts = () => page.locator('.ash-sessions-list[data-mode="code"] [data-item^="untitled:"]');
	await page.locator('[data-action-id="sessions.newSession"] button').click();
	await expect(drafts()).toHaveCount(0);
	const identity = await active().getAttribute('data-untitled-session-id');
	expect(identity).toBeTruthy();
	let editor = new Editor(active());
	await editor.waitForEditorFocus();
	await page.keyboard.insertText('Keep this unsent sidebar draft');
	await expect(drafts()).toHaveCount(0);
	await expect(editor.input).toBeFocused();

	await page.locator('[data-action-id="sessions.newSession"] button').click();
	await expect(active()).not.toHaveAttribute('data-untitled-session-id', identity!);
	await expect(drafts()).toHaveCount(0);
	await page.locator('[data-action-id="sessions.search"] button').press('Enter');
	await page.getByRole('dialog', { name: 'Search', exact: true })
		.locator(`[role="option"][data-list-id="draft:${identity}"]`).click();
	await expect(active()).toHaveAttribute('data-untitled-session-id', identity!);
	await new Editor(active()).waitForEditorContents(text => text === 'Keep this unsent sidebar draft');

	page = await workbench.reopenAgentsWindow(application, page);
	if (target.kind === 'browser') {
		await expect.poll(() => page.evaluate(() => globalThis.ashWebWorkbenchHost?.api.appServer.getConnectionState())).toBe('ready');
	}
	await expect(drafts()).toHaveCount(0);
	await expect(active()).toHaveAttribute('data-untitled-session-id', identity!);
	await new Editor(active()).waitForEditorContents(text => text === 'Keep this unsent sidebar draft');
	const chatPage = await new Workbench(page).switchAgentWindowMode('chat');
	if (target.kind === 'electron') {
		await expect(chatPage.locator('.ash-chat-navigation-list')).toBeVisible();
		expect(await new Workbench(chatPage).switchAgentWindowMode('code')).toBe(page);
	}
	await expect(drafts()).toHaveCount(0);
	editor = new Editor(active());
	await editor.waitForEditorFocus();
	await page.keyboard.press('ControlOrMeta+A');
	await page.keyboard.press('Backspace');
	await expect(drafts()).toHaveCount(0);
	await expect(editor.input).toBeFocused();
	await page.screenshot({ path: testInfo.outputPath('code-draft-history.png') });
});

for (const [mode, locale] of [['code', 'en'], ['code', 'zh-CN'], ['chat', 'en']] as const) {
	const name = mode === 'chat' ? 'Chat reads selected external attachments through tools' : `Sessions file preparation and source drafts survive submission and reopen in ${locale}`;
	test(name, { tag: mode === 'chat' ? ['@electron-app-server'] : ['@browser-app-server', '@electron-app-server'] }, async ({ application, target, webAppServer, workbench, restartWorkbench, testWorkspace }, testInfo) => {
		test.setTimeout(180_000);
		if (locale === 'zh-CN') {
			await workbench.quickaccess.runCommand('workbench.action.configureLocale');
			const language = workbench.page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
			await language.fill('简体中文');
			await language.press('Enter');
			({ application, workbench } = await restartWorkbench());
		}
		const copy = locale === 'zh-CN'
			? { code: '代码', picker: '选择聊天模型', auto: '自动', open: '打开 draft-source.txt', addContext: '添加上下文', upload: '上传', folder: '添加文件夹', rename: '会话名称', detach: '在新窗口中打开' }
			: { code: 'Code', picker: 'Choose a chat model', auto: 'Auto', open: 'Open draft-source.txt', addContext: 'Add context', upload: 'Upload', folder: 'Add folder', rename: 'Session name', detach: 'Open in new window' };
		const provider = 'custom-sessions-draft-fixture';
		const model = { provider, model: 'sessions-draft-model' };
		const requests: unknown[] = [];
		const file = testInfo.outputPath('saved.txt');
		const folder = testInfo.outputPath('external-folder');
		const child = join(folder, 'nested', 'child.txt');
		const transferredFile = testInfo.outputPath('transfer.txt');
		const transferredFolder = testInfo.outputPath('transfer.png');
		const transferredChild = join(transferredFolder, 'inside.txt');
		const transferMarker = 'transferred_file_only_read_by_tool';
		const transferChildMarker = 'transferred_child_only_read_by_tool';
		const fileMarker = 'external_file_read_only_by_tool';
		const childMarker = 'external_child_read_only_by_tool';
		const calls = target.kind === 'electron' ? [
			{ name: 'read_file', args: { path: pathToFileURL(file).href, offset: null, limit: null } },
			{ name: 'glob', args: { path: pathToFileURL(folder).href, pattern: '**/*.txt' } },
			{ name: 'read_file', args: { path: child, offset: null, limit: null } },
			{ name: 'read_file', args: { path: transferredFile, offset: null, limit: null } },
			{ name: 'read_file', args: { path: transferredChild, offset: null, limit: null } },
		] : [];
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
			const call = calls[requests.length - 1];
			const delta = call ? {
				tool_calls: [{ index: 0, id: 'read-' + requests.length, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }],
			} : { content: 'Synthetic attachment received' };
			const chunk = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'draft-fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
			response.end(chunk(delta, null) + chunk({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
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
			const project = 'Draft fixture project';
			if (mode === 'code' && target.kind === 'electron') {
				await client.request(APP_SERVER_METHODS['project/create'], {
					commandId: 'draft-fixture-project', projectId: randomUUID(), name: project, description: '', scope: 'code',
					materials: [{ kind: 'folder', name: basename(testWorkspace.directory), path: pathToFileURL(testWorkspace.directory).href }],
				});
			}
			const settings = await readUserSettings(workbench.page);
			await writeUserSettings(workbench.page, JSON.stringify({ ...JSON.parse(settings.content), 'models.hidden': [{ ...model, visible: true }] }), settings.revision);
			let page = await workbench.openAgentsWindow(target.kind, mode);
			if (mode === 'code') await page.locator('[data-action-id="sessions.newSession"] button').click();
			const active = () => page.locator(mode === 'chat' ? '.ash-native-chat-widget:visible .ash-chat' : '.ash-sessions-chat-slot.active:visible .ash-chat');
			const titlebar = page.locator('.ash-sessions-titlebar-widget');
			await expect(active()).toHaveAttribute('data-untitled-session-id', /.+/u);
			if (mode === 'code') {
				await expect(titlebar).toBeHidden();
				const workspacePicker = active().locator('.ash-sessions-workspace-picker');
				if (target.kind === 'electron') {
					await workspacePicker.press('ArrowDown');
					await page.getByRole('menuitemradio', { name: project, exact: true }).click();
					await expect(workspacePicker).toContainText(project);
				} else {
					// The browser uses the workspace authorized by its host.
					await expect.poll(() => workspacePicker.getAttribute('aria-label')).toContain(testWorkspace.directory);
				}
			}
			await active().locator('.ash-chat-input-model-action').press('ArrowDown');
			const picker = page.getByRole('dialog', { name: copy.picker, exact: true });
			await expandChatModelList(picker);
			if (mode === 'chat') {
				await picker.getByRole('menuitemradio', { name: model.model, exact: true }).click();
			} else {
				const automatic = picker.getByRole('switch', { name: copy.auto, exact: true });
				if (await automatic.isChecked()) await automatic.press('Space');
				const search = picker.getByRole('searchbox').or(picker.getByRole('combobox'));
				await search.fill(model.model);
				await expect(picker.getByRole('menuitemradio')).toHaveCount(1);
				await search.press('Enter');
			}
			if (target.kind === 'electron') {
				if (!('windows' in application)) throw new Error('Expected Electron');
				await mkdir(join(folder, 'nested'), { recursive: true });
				await writeFile(child, childMarker);
				await writeFile(file, fileMarker);
				await active().getByRole('button', { name: copy.addContext, exact: true }).click();
				const upload = page.waitForEvent('filechooser');
				await page.getByRole('menuitem', { name: copy.upload, exact: true }).press('Enter');
				await (await upload).setFiles(file);
				await expect(active().locator('.ash-chat-code-reference')).toHaveText('saved.txt');
				const original = await application.evaluateHandle(({ dialog }) => dialog.showOpenDialog);
				try {
					await application.evaluate(({ dialog }, path) => {
						dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
					}, folder);
					await active().getByRole('button', { name: copy.addContext, exact: true }).click();
					await page.getByRole('menuitem', { name: copy.folder, exact: true }).press('Enter');
					await expect(active().locator('.ash-chat-code-reference')).toHaveText(['saved.txt', 'external-folder']);
				} finally {
					await application.evaluate(({ dialog }, saved) => { dialog.showOpenDialog = saved; }, original);
					await original.dispose();
				}

				await mkdir(transferredFolder);
				await writeFile(transferredFile, transferMarker);
				await writeFile(transferredChild, transferChildMarker);
				const editor = new Editor(active());
				await editor.waitForEditorFocus();
				const references = active().locator('.ash-chat-code-reference');
				const drop = mode === 'chat' ? transferredFolder : transferredFile;
				const paste = mode === 'chat' ? transferredFile : transferredFolder;
				const bounds = (await editor.element.boundingBox())!;
				const session = await page.context().newCDPSession(page);
				try {
					for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
						await session.send('Input.dispatchDragEvent', {
							type, x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2,
							data: { items: [], files: [drop], dragOperationsMask: 1 },
						});
					}
				} finally {
					await session.detach();
				}
				await expect(references).toHaveText(['saved.txt', 'external-folder', basename(drop)]);
				const savedClipboard = await application.evaluateHandle(({ clipboard }) => clipboard.read());
				try {
					await application.evaluate(({ clipboard, ClipboardItem }, uri) => clipboard.write([new ClipboardItem({ 'text/uri-list': uri })]), pathToFileURL(paste).href);
					await editor.input.press('ControlOrMeta+v');
					await expect(references).toHaveText(['saved.txt', 'external-folder', basename(drop), basename(paste)]);
				} finally {
					await application.evaluate(({ clipboard }, saved) => saved.length ? clipboard.write(saved) : clipboard.clear(), savedClipboard);
					await savedClipboard.dispose();
				}
			}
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
			const expected = [{ name: 'pasted-source.txt', content: marker }];
			if (target.kind === 'electron') {
				const uri = pathToFileURL(file).href;
				const transferred = [
					{ name: 'transfer.txt', content: 'File: ' + pathToFileURL(transferredFile).href },
					{ name: 'transfer.png', content: 'Directory: ' + pathToFileURL(transferredFolder).href },
				];
				expected.unshift(...(mode === 'chat' ? transferred.reverse() : transferred));
				expected.unshift({ name: 'saved.txt', content: 'File: ' + uri }, { name: 'external-folder', content: 'Directory: ' + pathToFileURL(folder).href });
				expect(JSON.stringify(requests[0])).toContain(uri);
				expect(JSON.stringify(requests[0])).toContain(pathToFileURL(folder).href);
				expect(JSON.stringify(requests[0])).not.toContain('child.txt');
				expect(JSON.stringify(requests[0])).not.toContain(fileMarker);
				expect(JSON.stringify(requests[0])).not.toContain(childMarker);
				expect(JSON.stringify(requests[1])).toContain(fileMarker);
				expect(JSON.stringify(requests[2])).toContain('child.txt');
				expect(JSON.stringify(requests[2])).not.toContain(childMarker);
				expect(JSON.stringify(requests[3])).toContain(childMarker);
				expect(JSON.stringify(requests[0])).not.toContain(transferMarker);
				expect(JSON.stringify(requests[0])).not.toContain(transferChildMarker);
				expect(JSON.stringify(requests[4])).toContain(transferMarker);
				expect(JSON.stringify(requests[5])).toContain(transferChildMarker);
			}
			expect(accepted.turns.flatMap(turn => turn.items).filter(item => item.type === 'userContext').map(item => ({ name: item.name, content: item.content }))).toEqual(expected);
			expect(requests.some(request => JSON.stringify(request).includes(marker))).toBe(true);
			await expect(active().locator('.ash-chat-input-attachment-item')).toHaveCount(0);
			await writeFile(testInfo.outputPath('model-requests.json'), JSON.stringify(requests, null, 2));
			if (mode === 'chat') return;
			const title = titlebar.locator('.ash-sessions-titlebar-conversation-title');
			const more = titlebar.locator('.ash-sessions-titlebar-more');
			await expect(title).toBeVisible();
			await expect(more.locator('[data-ash-icon-id="ellipsis"]')).toBeVisible();
			await title.click();
			await expect(more).toHaveAttribute('aria-expanded', 'false');
			await title.dblclick();
			const rename = titlebar.getByRole('textbox', { name: copy.rename, exact: true });
			await expect(rename).toBeFocused();
			await rename.fill('Attachment fixture conversation');
			await rename.press('Enter');
			await expect(title).toHaveText('Attachment fixture conversation');
			await expect(more).toBeFocused();
			expect((await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId })).session?.title).toBe('Attachment fixture conversation');
			await more.press('ArrowDown');
			await expect(page.getByRole('menuitem', { name: copy.detach, exact: true })).toBeVisible();
			await page.keyboard.press('Escape');
			await testInfo.attach('accepted-thread', { body: JSON.stringify(accepted, null, 2), contentType: 'application/json' });

			await writeFile(join(testWorkspace.directory, 'draft-source.txt'), 'original draft source snapshot\n');
			await page.locator('[data-action-id="sessions.newSession"] button').click();
			await expect(titlebar).toBeHidden();
			const commands = new QuickAccess(page);
			await commands.open('draft-source.txt');
			await commands.select('draft-source.txt');
			await new Editor(page.locator('[data-part="editor"]')).waitForEditorContents(text => text.trimEnd() === 'original draft source snapshot');
			await active().getByRole('button', { name: copy.addContext, exact: true }).click();
			const chooser = page.waitForEvent('filechooser');
			await page.getByRole('menuitem', { name: copy.upload, exact: true }).press('Enter');
			await (await chooser).setFiles(join(testWorkspace.directory, 'draft-source.txt'));
			const source = () => active().getByRole('button', { name: copy.open, exact: true });
			await expect(source()).toBeVisible();
			await source().hover();
			await expect(page.locator('.ash-hover')).toContainText('draft-source.txt');
			if (target.kind === 'electron') {
				await expect(page.locator('.ash-hover')).toContainText('file:///');
				await expect(page.locator('.ash-hover')).not.toContainText('original draft source snapshot');
			}
			const sourceUri = (await page.locator('.ash-hover').innerText()).trim();
			await page.mouse.move(0, 0);
			const editor = new Editor(active());
			await editor.waitForEditorFocus();
			await page.keyboard.insertText('Keep this source draft');
			const identity = await active().getAttribute('data-untitled-session-id');
			page = await workbench.reopenAgentsWindow(application, page);
			await page.locator('.ash-window-mode-control').getByRole('button', { name: copy.code, exact: true }).click();
			await expect(active()).toHaveAttribute('data-untitled-session-id', identity!);
			await expect(page.locator('.ash-sessions-titlebar-widget')).toBeHidden();
			await expect(source()).toBeVisible();
			await source().hover();
			await expect(page.locator('.ash-hover')).toContainText(sourceUri);
			await page.mouse.move(0, 0);
			await new Editor(active()).waitForEditorContents(text => text.replace(/\s+/gu, ' ').trimEnd().endsWith('Keep this source draft'));
			await page.screenshot({ path: testInfo.outputPath('restored-source-draft.png') });
		} finally {
			await connection?.close();
			await control?.close();
			server.closeAllConnections();
			await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
		}
	});
}
