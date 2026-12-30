import { createServer } from 'node:http';
import { expect, test } from '../../../automation/test.js';
import { Editor } from '../../../automation/editor.js';
import { Workbench } from '../../../automation/workbench.js';
import type { ElectronApplication } from '@playwright/test';
import { chooseFixtureModel, expandChatModelList } from './chatModelPicker.js';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { connectProfile } from './sessionProfileFixture.js';
import { ashFixtureModel, configureAshModel, createAshModelServer } from './ashModelFixture.js';

// The input layout checks need one visible model with reasoning effort in a fresh profile.
const pickerTest = test.extend({
	backendConfiguration: async ({ target }, use) => {
		if (target.appServerMode !== 'required') return use(undefined);
		await using catalog = createServer((_request, response) => {
			response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'gpt-6-luna' }] }));
		});
		await new Promise<void>(resolve => catalog.listen(0, '127.0.0.1', resolve));
		const address = catalog.address();
		if (!address || typeof address === 'string') throw new Error('Missing model catalog port');
		await use(`schemaVersion = 10\n[connections.openai]\nconnection = "openai"\nprovider = "openai"\nbaseUrl = "http://127.0.0.1:${address.port}/v1"\n`);
	},
	workbench: async ({ workbench, target, application, webAppServer, testWorkspace }, use) => {
		if (target.appServerMode === 'required') {
			const { client, close } = await connectProfile(application, webAppServer, testWorkspace.directory, workbench.page);
			try {
				await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: 'openai', apiKey: 'isolated-picker-fixture-key' });
			} finally { await close(); }
		}
		await use(workbench);
	},
});

pickerTest('Code shows its model and effort inside the input', async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const code = page.locator('.ash-sessions-chat-input:visible');
	const codeCard = code.locator('.ash-chat-input-container');
	const codeActions = codeCard.getByRole('toolbar', { name: 'Chat input actions', exact: true });
	const codeModel = codeActions.locator('.ash-chat-input-model-action');
	const codeDictation = codeActions.getByRole('button', { name: 'Dictate message', exact: true });
	await expect(code.locator('.ash-chat-input-model-action')).toHaveCount(1);
	await expect(codeModel).toBeVisible();
	await expect(codeDictation).toBeVisible();
	const add = code.getByRole('button', { name: 'Add context', exact: true });
	await expect(add).toHaveAccessibleDescription('Permissions: Manual');
	await add.click();
	await expect(page.getByRole('menuitem', { name: 'Upload', exact: true })).toBeVisible();
	await expect(page.getByRole('menuitemcheckbox', { name: 'Deep search', exact: true })).toHaveCount(0);
	await page.keyboard.press('Escape');
	const picker = page.getByRole('dialog', { name: 'Choose a chat model', exact: true });
	await codeModel.press('ArrowDown');
	await expect(picker).toBeVisible();
	if (target.appServerMode === 'required') {
		await expandChatModelList(picker);
		await picker.getByRole('menuitemradio', { name: 'GPT-6-Luna', exact: true }).press('Enter');
		await expect(picker.getByRole('slider', { name: 'Effort', exact: true })).toBeVisible();
	}
	await page.keyboard.press('Escape');
	await expect(picker).toBeHidden();
	await expect(codeModel).toBeFocused();
	if (target.appServerMode === 'required') {
		await expect(codeModel).toContainText('GPT-6-Luna');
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

pickerTest('Chat shares input operations with model settings on the right and no mode picker', async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'chat');
	const composer = page.locator('.ash-sessions-chat-slot.active[data-conversation-kind="chat"] .ash-chat-input-part');
	const card = composer.locator('.ash-chat-input-container');
	const editor = new Editor(card);
	const actions = card.getByRole('toolbar', { name: 'Chat input actions', exact: true });
	const model = actions.locator('.ash-chat-input-model-action');
	await expect(card).toBeVisible();
	const placeholder = card.locator('.stanza-editor-placeholder-text:visible');
	if (target.kind === 'electron') await expect(placeholder).toHaveText('Describe a task or ask a question');
	else await expect(placeholder).toHaveCount(0);
	await expect(composer.locator('[data-action-id="ash.chat.input.agent"]')).toHaveCount(0);
	await expect(composer.locator('.ash-chat-permission-indicator')).toHaveCount(0);
	await expect(card.locator('[data-action-id="ash.chat.input.model"]')).toHaveCount(1);
	const add = card.getByRole('toolbar', { name: 'Add context', exact: true }).getByRole('button', { name: 'Add context', exact: true });
	await expect(add.locator('[data-ash-icon-id="add-large"]')).toBeVisible();
	await expect(actions.locator('[data-action-id="ash.chat.input.voice"] button')).toBeEnabled({ enabled: target.kind === 'electron' && target.appServerMode === 'required' });
	await expect(model).toBeVisible();
	await model.focus();
	await page.keyboard.press('ArrowDown');
	const picker = page.getByRole('dialog', { name: 'Choose a chat model', exact: true });
	await expect(picker).toBeVisible();
	if (target.appServerMode === 'required') {
		await expandChatModelList(picker);
		const automatic = picker.getByRole('switch', { name: 'Auto', exact: true });
		if (await automatic.isVisible() && await automatic.isChecked()) await automatic.press('Space');
		const search = picker.getByRole('searchbox').or(picker.getByRole('combobox'));
		if (await search.isVisible()) await search.fill('Luna');
		const option = picker.getByRole('menuitemradio', { name: 'GPT-6-Luna', exact: true });
		await expect(option).toBeVisible();
		await option.press('Enter');
		if (target.kind === 'electron') await expect(picker.getByRole('slider', { name: 'Effort', exact: true })).toBeVisible();
		else await expect(picker).toBeHidden();
	}
	if (await picker.isVisible()) await page.keyboard.press('Escape');
	await expect(picker).toBeHidden();
	if (target.appServerMode === 'required') await expect(model).toContainText('GPT-6-Luna');
	await expect(model).toBeFocused();
	await editor.input.focus();
	await page.keyboard.insertText('Prepare a presentation');
	await expect(actions.locator('[data-action-id="ash.chat.input.send"] button')).toBeEnabled({ enabled: target.kind === 'browser' || target.appServerMode === 'required' });
	await expect(model).toBeVisible();
	await page.keyboard.press('Alt+F1');
	const help = page.locator('.ash-accessible-view-content');
	await expect(help).toHaveValue(/Enter (?:to send|sends a message).*Shift\+Enter/u);
	await expect(help).toHaveValue(/The model picker moves below the input on the right/u);
	await page.keyboard.press('Escape');
	await editor.waitForEditorFocus();
});

test('Chat input toolbar and help use the Chinese display language', async ({ target, workbench, restartWorkbench }) => {
	await workbench.quickaccess.runCommand('workbench.action.configureLocale');
	const language = workbench.page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
	await language.fill('简体中文');
	await language.press('Enter');
	const restarted = await restartWorkbench();
	const page = await restarted.workbench.openAgentsWindow(target.kind, 'chat');
	const composer = page.locator('.ash-sessions-chat-slot.active[data-conversation-kind="chat"] .ash-chat-input-part');
	await expect(composer.getByRole('toolbar', { name: '聊天输入操作', exact: true })).toBeVisible();
	const editor = new Editor(composer);
	await editor.input.focus();
	await editor.waitForEditorFocus();
	await page.keyboard.insertText('中文输入帮助');
	const send = composer.locator('[data-action-id="ash.chat.input.send"] button');
	if (await send.isEnabled()) await send.focus();
	await page.keyboard.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/模型选择器移到输入框右下方/u);
	await page.keyboard.press('Escape');
	await editor.waitForEditorFocus();
});

test('Chat retains its draft and attachments when visiting Code and reopening', async ({ application, target, workbench }) => {
	let page = await workbench.openAgentsWindow(target.kind, 'chat');
	const surface = target.kind === 'browser' ? '.ash-native-chat' : '.ash-native-chat-widget .ash-chat';
	const draftSelector = `[data-part="sessions"] ${surface}[data-untitled-session-id]`;
	const draft = page.locator(draftSelector);
	await expect(draft).toBeVisible();
	const editor = new Editor(draft);
	await editor.input.focus();
	await editor.waitForEditorFocus();
	await page.keyboard.insertText('Prepare a presentation');
	// Desktop retains a separate pane. Web restores each mode in a shared grid.
	const chatInput = target.kind === 'electron' ? await editor.input.elementHandle() : undefined;
	const composer = draft.locator('.ash-chat-input-part');
	await composer.getByRole('button', { name: 'Add context', exact: true }).click();
	const [upload] = await Promise.all([
		page.waitForEvent('filechooser'),
		page.getByRole('menuitem', { name: 'Upload', exact: true }).click(),
	]);
	await upload.setFiles({ name: 'brief.txt', mimeType: 'text/plain', buffer: Buffer.from('Presentation brief') });
	await expect(composer.locator('.ash-chat-code-reference')).toHaveText('brief.txt');
	const identity = await draft.getAttribute('data-untitled-session-id');
	expect(identity).toBeTruthy();
	const codePage = await new Workbench(page).switchAgentWindowMode('code');
	const code = codePage.locator('[data-part="sessions"] .ash-chat[data-untitled-session-id]:visible');
	await expect(code).toBeVisible();
	// Chat and Code own independent drafts and attachments.
	await expect(code).not.toHaveAttribute('data-untitled-session-id', identity!);
	await expect(code.locator('.ash-chat-code-reference')).toHaveCount(0);
	expect(await new Workbench(codePage).switchAgentWindowMode('chat')).toBe(page);
	await expect(draft).toBeVisible();
	await expect(draft).toHaveAttribute('data-untitled-session-id', identity!);
	await editor.input.focus();
	await page.keyboard.press('End');
	await page.keyboard.insertText(' with speaker notes');
	await expect(editor.lines).toContainText('Prepare a presentation');
	await expect(editor.lines).toContainText('with speaker notes');
	await expect(composer.locator('.ash-chat-code-reference')).toHaveText('brief.txt');
	if (chatInput) expect(await editor.input.evaluate((input, previous) => input === previous, chatInput)).toBe(true);
	await expect(page.locator('[data-part="sidebar"] [data-view-container-id="ash.collaboration"]')).toHaveCount(0);
	await editor.input.focus();
	await page.keyboard.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/attach files|attachments|attachment button/i);
	await page.keyboard.press('Escape');
	await editor.waitForEditorFocus();
	await chatInput?.dispose();
	page = await workbench.reopenAgentsWindow(application, page);
	const restoredChat = page.locator(draftSelector);
	await expect(restoredChat).toHaveAttribute('data-untitled-session-id', identity!);
	const restored = new Editor(restoredChat);
	await expect(restored.lines).toContainText('Prepare a presentation');
	await expect(restored.lines).toContainText('with speaker notes');
	await expect(restoredChat.locator('.ash-chat-code-reference')).toHaveText('brief.txt');
});

test('Deep search applies only to the selected Chat message', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	await application.evaluate(({ app }, directory) => app.setPath('documents', directory), testWorkspace.directory);
	const { promise: firstReply, resolve: release } = Promise.withResolvers<void>();
	const models: string[] = [];
	const requests: { user: string; instructions: string; tools: string[]; }[] = [];
	await using catalog = createAshModelServer(models, body => {
		const { messages, tools } = JSON.parse(body) as { messages: { role: string; content: unknown; }[]; tools?: { function: { name: string; }; }[]; };
		if (tools?.length) {
			const user = messages.filter(message => message.role === 'user');
			const instructions = messages.filter(message => message.role === 'system' || message.role === 'developer');
			requests.push({ user: JSON.stringify(user), instructions: JSON.stringify(instructions), tools: tools.map(tool => tool.function.name) });
		}
		return undefined;
	}, undefined, firstReply);
	await configureAshModel(catalog, application, workbench, testWorkspace.directory);
	const page = await workbench.openAgentsWindow(target.kind, 'chat');
	const widget = page.locator('.ash-native-chat-widget:visible');
	await chooseFixtureModel(page, widget, ashFixtureModel.model);
	const composer = widget.locator('.ash-chat-input-part');
	const selected = composer.getByRole('button', { name: 'Remove deep search', exact: true });
	const reply = widget.getByText('Answer from Ash', { exact: true });
	const send = async (text: string) => {
		const editor = new Editor(widget);
		await editor.input.focus();
		await editor.waitForTypeInEditor(text);
		await editor.input.press('Enter');
	};
	await composer.getByRole('button', { name: 'Add context', exact: true }).click();
	const deepSearch = page.getByRole('menuitemcheckbox', { name: 'Deep search', exact: true });
	await expect(deepSearch).not.toBeChecked();
	await deepSearch.click();
	await expect(selected).toBeVisible();
	try {
		await send('Compare the original papers');
		await expect.poll(() => models.length).toBe(1);
		await expect(selected).toHaveCount(0);
		await send('Rephrase the conclusion');
		const queue = composer.locator('.ash-chat-input-queue-row');
		await expect(queue.locator('.ash-chat-input-queue-preview')).toHaveText('Rephrase the conclusion');
		await expect(queue.locator('.ash-chat-input-queue-detail')).toHaveCount(0);
		await composer.getByRole('button', { name: 'Add context', exact: true }).click();
		await expect(deepSearch).not.toBeChecked();
		await deepSearch.click();
		await send('Look up the replication');
		const research = queue.filter({ hasText: 'Look up the replication' });
		await expect(research.locator('.ash-chat-input-queue-detail')).toHaveText('Deep search');
		await expect(research.getByRole('button', { name: 'Steer' })).toHaveCount(0);
		await expect(selected).toHaveCount(0);
	} finally {
		release();
	}
	await expect(reply).toHaveCount(3);
	const instruction = 'Deep search is selected for this message.';
	expect(requests).toHaveLength(3);
	expect(requests[0].user).toContain('Compare the original papers');
	expect(requests[0].user).not.toContain(instruction);
	expect(requests[0].instructions).toContain(instruction);
	expect(requests[0].tools).toEqual(expect.arrayContaining(['web_read', 'literature_search', 'image_search']));
	expect(requests[1].user).toContain('Rephrase the conclusion');
	expect(requests[1].instructions).not.toContain(instruction);
	expect(requests[2].user).toContain('Look up the replication');
	expect(requests[2].instructions).toContain(instruction);
});

test('Chat stops a reply and opens in a new window without changing directories or creating a project', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const { promise: firstReply, resolve: release } = Promise.withResolvers<void>();
	await application.evaluate(({ app }, directory) => app.setPath('documents', directory), testWorkspace.directory);
	const requests: string[] = [];
	await using catalog = createAshModelServer(requests, '', undefined, firstReply);
	await configureAshModel(catalog, application, workbench, testWorkspace.directory);
	const { client, close } = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const page = await workbench.openAgentsWindow(target.kind, 'chat');
		const widget = page.locator('.ash-native-chat-widget:visible');
		await chooseFixtureModel(page, widget, ashFixtureModel.model);
		const editor = new Editor(widget);
		const send = async (text: string) => {
			await editor.input.focus();
			await editor.waitForTypeInEditor(text);
			await editor.input.press('Enter');
		};
		const composer = widget.locator('.ash-chat-input-part');
		const card = composer.locator('.ash-chat-input-container');
		const model = composer.locator('.ash-chat-input-footer .ash-chat-input-model-action');
		await expect(card).toHaveClass(/\bexpanded\b/u);
		await expect(card.locator('.ash-chat-input-model-action')).toBeVisible();
		await send('创建示例 CSV 文件');
		await expect.poll(() => requests.length).toBe(1);
		const chat = widget.locator('.ash-chat');
		const stop = chat.locator('[data-action-id="ash.chat.input.interrupt"] button');
		await expect(stop).toBeEnabled();
		await expect(card).not.toHaveClass(/\bexpanded\b/u);
		await expect(model).toBeVisible();
		await expect(card.locator('.ash-chat-input-model-action')).toHaveCount(0);
		const sessionId = (await chat.getAttribute('data-session-id'))!;
		const threadId = (await chat.getAttribute('data-thread-id'))!;
		const read = () => client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId });
		const snapshot = await read();
		const { session } = await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId });
		expect(session?.executionTarget?.type).toBe('local');
		expect(snapshot.directory?.type).toBe('local');
		expect(session?.executionTarget?.root).toMatch(/[\\/]Ash[\\/]\d{4}-\d{2}-\d{2}[\\/]创建示例-csv-文件$/u);
		await expect(chat.locator('.ash-session-workspace-status')).toBeHidden();
		expect(snapshot.directory).not.toEqual(session?.executionTarget);
		expect(snapshot.thread.turns[0]?.directory).toEqual(snapshot.directory);
		const changes = chat.locator('.ash-chat-activity').filter({ hasText: 'Workspace' });
		await expect(changes).toHaveCount(0);
		await stop.click();
		await expect.poll(async () => (await read()).thread.turns[0]?.status).toBe('interrupted');
		await expect(stop).toBeHidden();
		await expect(chat).not.toContainText('CoreOperationFailed');
		release();
		await send('Continue in the same chat');
		await expect(chat).toContainText('Answer from Ash');
		await expect.poll(async () => (await read()).thread.turns.map(turn => turn.status)).toEqual(['interrupted', 'completed']);
		await expect(composer.locator('.ash-chat-context-usage-button')).toHaveCount(0);
		await expect(card).not.toHaveClass(/\bexpanded\b/u);
		await composer.screenshot({ path: testInfo.outputPath('chat-follow-up.png') });
		await editor.input.focus();
		await page.keyboard.insertText('Short reply');
		await expect(card).not.toHaveClass(/\bexpanded\b/u);
		await editor.input.press('Shift+Enter');
		await page.keyboard.insertText('Second line');
		await expect(card).toHaveClass(/\bexpanded\b/u);
		await expect(model).toBeVisible();
		await expect(editor.input).toBeFocused();
		await editor.input.press('ControlOrMeta+a');
		await editor.input.press('Backspace');
		await expect(card).not.toHaveClass(/\bexpanded\b/u);
		await expect(editor.input).toBeFocused();
		await expect(changes).toHaveCount(0);
		const library = page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true });
		await library.click();
		const row = page.locator('.ash-chat-navigation-list:visible [data-parent-section="recent"] .ash-chat-navigation-item:visible').first();
		await row.click({ button: 'right' });
		await page.getByRole('menu').screenshot({ path: testInfo.outputPath('chat-menu.png') });
		const [popup] = await Promise.all([
			application.waitForEvent('window'),
			page.getByRole('menuitem', { name: 'Open in new window', exact: true }).click(),
		]);
		const detached = popup.locator('.ash-chat-window-editor .ash-native-chat');
		await expect(detached).toHaveAttribute('data-session-id', sessionId);
		await expect(detached).toHaveAttribute('data-thread-id', threadId);
		await expect(detached.getByText('Answer from Ash', { exact: true })).toBeInViewport();
		await expect(detached.locator('.ash-chat-input-footer .ash-chat-input-model-action')).toBeVisible();
		await expect(detached.locator('.ash-chat-context-usage-button')).toHaveCount(0);
		await expect(detached.getByRole('textbox', { name: 'Chat message' })).toBeInViewport();
		await popup.screenshot({ path: testInfo.outputPath('detached-chat.png'), scale: 'css' });
		await expect(library).toHaveAttribute('aria-current', 'page');
		await popup.getByRole('button', { name: 'Return to main window', exact: true }).click();
		await expect.poll(() => popup.isClosed()).toBe(true);
		await expect(widget).toBeVisible();
		await expect(chat).toHaveAttribute('data-thread-id', threadId);
		await expect(chat.locator('.ash-session-workspace-status')).toBeHidden();
		expect((await read()).directory).toEqual(snapshot.directory);
		expect((await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId })).session?.executionTarget).toEqual(session?.executionTarget);
		const { projects } = await client.request(APP_SERVER_METHODS['project/list'], {});
		expect(projects.some(project => project.sessionIds?.includes(sessionId))).toBe(false);
	} finally {
		release();
		await close();
	}
});

test('Forking a private chat shares its directory without adding a workspace change', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	await application.evaluate(({ app }, directory) => app.setPath('documents', directory), testWorkspace.directory);
	await using catalog = createAshModelServer([]);
	await configureAshModel(catalog, application, workbench, testWorkspace.directory);
	const { client, close } = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const page = await workbench.openAgentsWindow(target.kind, 'chat');
		const widget = page.locator('.ash-native-chat-widget:visible');
		await chooseFixtureModel(page, widget, ashFixtureModel.model);
		const chat = widget.locator('.ash-chat');
		const send = async (text: string) => {
			const editor = new Editor(widget);
			await editor.input.focus();
			await editor.waitForTypeInEditor(text);
			await editor.input.press('Enter');
		};
		await send('Chat to fork');
		const reply = chat.getByText('Answer from Ash', { exact: true });
		await expect(reply).toBeVisible();
		const sessionId = (await chat.getAttribute('data-session-id'))!;
		const threadId = (await chat.getAttribute('data-thread-id'))!;
		const snapshot = await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId });
		const changes = chat.locator('.ash-chat-activity').filter({ hasText: 'Workspace' });
		const sidebar = page.locator('.ash-chat-navigation-list');
		const original = sidebar.locator(`[data-item="ash:${sessionId}"] .ash-chat-navigation-item`);
		await original.click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Fork', exact: true }).click();
		await expect(chat).not.toHaveAttribute('data-thread-id', threadId);
		await expect(chat).toHaveAttribute('data-thread-id', /.+/);
		const forkId = (await chat.getAttribute('data-thread-id'))!;
		const fork = await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId: forkId });
		expect(fork.directory?.type).toBe('local');
		expect(fork.directory).toEqual(snapshot.directory);
		await expect(reply).toBeVisible();
		await expect(changes).toHaveCount(0);
		await send('Continue in the fork');
		await expect(reply).toHaveCount(2);
		await expect(changes).toHaveCount(0);
		await original.click();
		await expect(chat).toHaveAttribute('data-thread-id', threadId);
		await sidebar.locator('[data-thread-depth="1"] .ash-chat-navigation-item').click();
		await expect(chat).toHaveAttribute('data-thread-id', forkId);
		await expect(reply).toHaveCount(2);
		await expect(changes).toHaveCount(0);
	} finally {
		await close();
	}
});

test.describe('Native Ash Chat lifecycle', () => {
	test.use({ electronUserSettings: { 'window.startupWindow': 'ide', 'workbench.locale': 'zh-CN' } });

	test('queues an Ash Chat follow-up with Enter and edits it without Code send options', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }) => {
		const electron = application as ElectronApplication;
		const { promise: firstReply, resolve: finishFirstReply } = Promise.withResolvers<void>();
		const modelRequests: string[] = [];
		await using catalog = createAshModelServer(modelRequests, '', undefined, firstReply);
		await configureAshModel(catalog, electron, workbench, testWorkspace.directory);
		const { client, close } = await connectProfile(electron, undefined, testWorkspace.directory, workbench.page);
		try {
			const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'native-reply-queue', title: 'Native reply queue', access: 'profile', executionTarget: null, agent: { type: 'default' },
			});
			const { sessionId } = session;
			const { threadId } = session.threads[0];
			const read = async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId })).thread;
			const queued = async () => (await client.request(APP_SERVER_METHODS['queue/list'], { sessionId, threadId })).messages[0];
			const page = await workbench.openAgentsWindow(target.kind, 'chat');
			await page.locator(`[data-item="ash:${sessionId}"] .ash-sessions-list-item`).press('Enter');
			const chat = page.locator('.ash-native-chat-widget .ash-chat');
			await expect(chat).toHaveAttribute('data-thread-id', threadId);
			await client.request(APP_SERVER_METHODS['session/request'], {
				commandId: 'native-reply-queue-active', sessionId, request: {
					type: 'startTurn', threadId, expectedSequence: (await read()).sequence, model: ashFixtureModel,
					approvalMode: 'manual', input: [{ type: 'text', text: 'First Chat message' }],
				},
			});
			await expect.poll(() => modelRequests.length).toBe(1);
			const composer = new Editor(chat);
			await composer.waitForTypeInEditor('Queued Chat follow-up');
			const sendOptions = page.getByRole('button', { name: '更多发送选项', exact: true });
			await expect(sendOptions).toHaveCount(0);
			await composer.input.press('Enter');
			await expect.poll(async () => (await queued())?.status).toBe('pending');
			expect((await read()).turns.map(turn => turn.status)).toEqual(['running']);
			const row = chat.locator('.ash-chat-input-queue-row').filter({ hasText: 'Queued Chat follow-up' });
			await expect(row.getByRole('button', { name: '立即发送排队消息', exact: true })).toHaveCount(0);
			await expect(row.getByRole('button', { name: '移除排队消息', exact: true })).toBeVisible();
			await row.getByRole('button', { name: '更多排队消息操作', exact: true }).press('Enter');
			await page.getByRole('menuitem', { name: '\u7f16\u8f91\u6d88\u606f', exact: true }).click();
			const edit = page.getByRole('textbox', { name: '编辑队列消息', exact: true });
			await expect(edit).toHaveAccessibleDescription(/按 Ctrl 或 Command\+Enter 保存，按 Escape 取消/);
			await expect(sendOptions).toHaveCount(0);
			await edit.fill('Edited Chat follow-up');
			await edit.press('Control+Enter');
			await expect(chat.locator('.ash-chat-input-queue-row')).toContainText('Edited Chat follow-up');
			finishFirstReply();
			await expect.poll(async () => (await read()).turns.map(turn => turn.status)).toEqual(['completed', 'completed']);
			await expect(chat).toContainText('Edited Chat follow-up');
			await expect(chat).toContainText('Answer from Ash');
			expect(modelRequests).toEqual([ashFixtureModel.model, ashFixtureModel.model]);
		} finally {
			finishFirstReply();
			await close();
		}
	});
});
