import { readSavedCanvas } from '../../../automation/canvas.js';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { exportArtifactFormat, openArtifactExport, startArtifactChat } from '../../../automation/artifacts.js';
import { clickCanvasBackgroundMenu, openDesignWithProperties, inspectCanvasMenu, paintColor, paintPixel } from '../../../automation/design.js';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { PlaywrightApplication } from '../../../automation/playwrightDriver.js';
import type { Locator, Page } from '@playwright/test';
import { Workbench } from '../../../automation/workbench.js';
import { expect, test } from '../../../automation/test.js';
import { Editor } from '../../../automation/editor.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { readUserSettings, writeUserSettings } from '../../../automation/settings.js';
import { URI } from '../../../../src/ash/base/common/uri.js';
import { artifactFilesRoot } from '../../../../src/ash/platform/artifactCatalog/common/artifactFiles.js';
import { getSingleFolderWorkspaceIdentifier } from '../../../../src/ash/platform/workspaces/node/workspaces.js';
import { CanvasWorkspaceId } from '../../../../src/ash/sessions/contrib/canvas/common/canvasKinds.js';
import { documentFromShapes, serializeCanvasDocument } from '../../../../src/ash/sessions/contrib/canvas/common/model/canvasDocument.js';
import { createSlides } from '../../../../src/ash/sessions/test/browser/fixtures/artifactExampleShapes.js';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { expandChatModelList } from './chatModelPicker.js';
import { connectProfile } from './sessionProfileFixture.js';

async function writeCanvasFixture(profile: string, mode: CanvasWorkspaceId.Slides | CanvasWorkspaceId.Design) {
	const id = randomUUID();
	const directory = join(artifactFilesRoot(URI.file(profile)).fsPath, mode, id);
	await mkdir(directory, { recursive: true });
	const document = documentFromShapes(mode === CanvasWorkspaceId.Slides ? createSlides() : [], { documentId: id, artifactId: randomUUID(), mode });
	await writeFile(join(directory, 'manifest.json'), serializeCanvasDocument(document));
	return id;
}

function artifactLink(root: string, type: 'canvas' | 'docs' | 'sheet', id: string) {
	const workspace = getSingleFolderWorkspaceIdentifier(URI.file(root)).id;
	const query = new URLSearchParams({ workspace, folder: URI.file(root).toString() });
	return `ash://artifact/open/${type}/${id}?${query}`;
}

async function openBesideChat(application: PlaywrightApplication, link: string) {
	if (!('windows' in application)) throw new Error('Expected Electron application');
	await application.evaluate(({ app }, url) => { app.emit('open-url', { preventDefault() { } }, url); }, link);
}

async function hideArtifactBesideChat(page: Page) {
	await page.locator('[data-part="titlebar"]').getByRole('button', { name: '切换侧面板', exact: true, pressed: true }).press('Enter');
}

test.describe('Artifacts conversation ownership', () => {
	test.use({ gitRepository: true, electronUserSettings: { 'workbench.locale': 'zh-CN' } });

	const addFile = async (page: Page, surface: Locator, name: string, content = `Fixture contents of ${name}`) => {
		await surface.getByRole('button', { name: '添加上下文', exact: true }).click();
		const picker = page.waitForEvent('filechooser');
		await page.getByRole('menu', { name: '添加内容或上下文' }).getByRole('menuitem', { name: '上传', exact: true }).click();
		await (await picker).setFiles({ name, mimeType: name.endsWith('.html') ? 'text/html' : 'text/plain', buffer: Buffer.from(content) });
		await expect(surface.locator('.ash-chat-code-reference').getByText(name, { exact: true })).toBeVisible();
	};

	test('IDE and Code open a session artifact while Chat keeps its creation page', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
		if (!('evaluate' in application)) throw new Error('Expected a Desktop profile');
		const ide = workbench.page;
		await workbench.quickaccess.runCommand('workbench.action.chat.open');
		const profile = await application.evaluate(() => process.env.ASH_HOME!);
		const clientIdPath = join(profile, 'artifact-catalog', 'client-id');
		const proof = join(testWorkspace.directory, 'artifact-proof.md');
		const contents = 'Synthetic session artifact';
		const matchesContents = (text: string) => text.replace(/\s+/gu, ' ').trim() === contents;
		await writeFile(proof, contents);
		const title = '会话产物验证';
		const connection = await connectProfile(application, undefined, testWorkspace.directory, ide);
		try {
			const { session } = await connection.client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'session-artifacts-fixture', title, access: 'workspace', agent: { type: 'default' },
				executionTarget: { type: 'local', root: testWorkspace.directory },
			});
			if (!await ide.locator('.ash-chat-sessions-sidebar').isVisible()) {
				await workbench.quickaccess.runCommand('agentSessions.toggleAgentSessionsSidebar');
			}
			await ide.locator('.ash-chat-sessions-sidebar .ash-agent-session-row').filter({ hasText: title }).click();
			await expect.poll(() => readFile(clientIdPath, 'utf8').catch(() => '')).toMatch(/^[a-f\d-]{36}$/u);
			const clientId = await readFile(clientIdPath, 'utf8');
			await connection.client.request(APP_SERVER_METHODS['artifactCatalog/register'], {
				clientId,
				file: {
					id: createHash('sha256').update(proof).digest('hex'),
					resource: URI.file(proof).toString(),
					title: '验证文件',
					contentType: 'text/markdown',
					source: {
						providerId: 'local-agent-host', accountId: null, sessionId: session.sessionId,
						threadId: session.threads[0]!.threadId, itemId: 'fixture-output', partId: 'markdown',
					},
				},
			});
		} finally {
			await connection.close();
		}

		const artifacts = (page: Page) => page.locator('.ash-session-artifacts:visible').getByRole('button', { name: '产物（1）', exact: true });
		await artifacts(ide).press('Enter');
		await ide.getByRole('menuitem', { name: '验证文件', exact: true }).press('Enter');
		await workbench.editors.groupAt(0).editor.waitForEditorContents(matchesContents);

		const agents = await workbench.openAgentsWindow(target.kind);
		const mode = agents.locator('.ash-window-mode-control');
		await mode.getByRole('button', { name: 'Code', exact: true }).click();
		const creationPage = agents.locator('[data-action-id="sessions.open.artifacts"] > .ash-sessions-activity-item');
		await expect(creationPage).toHaveCount(0);
		await agents.locator('.ash-sessions-list-item').filter({ hasText: title }).click();
		const entry = artifacts(agents);
		await entry.press('ArrowDown');
		const file = agents.getByRole('menuitem', { name: '验证文件', exact: true });
		await expect(file).toBeFocused();
		await agents.screenshot({ path: testInfo.outputPath('code-session-artifacts.png') });
		await file.press('Escape');
		await expect(entry).toBeFocused();
		await entry.press('Enter');
		await file.press('Enter');
		await new Editor(agents.locator('[data-part="editor"]')).waitForEditorContents(matchesContents);

		await mode.getByRole('button', { name: 'Ash', exact: true }).click();
		await expect(agents.locator('.ash-session-artifacts:visible')).toHaveCount(0);
		await creationPage.click();
		await expect(agents.locator('.ash-library-home')).toBeVisible();
	});

	test('Artifacts reuses the ordinary Chat composer without bringing the Code workspace', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }) => {
		if (!('windows' in application)) throw new Error('Expected Electron application');
		const root = await realpath(testWorkspace.directory);
		const profile = await application.evaluate(() => process.env.ASH_HOME!);
		const link = artifactLink(root, 'canvas', await writeCanvasFixture(profile, CanvasWorkspaceId.Slides));
		const connection = await connectProfile(application, undefined, root, workbench.page);
		let sessionId: string;
		try {
			const { session } = await connection.client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'artifact-chat-composer-fixture', title: 'Retained Ash Chat', access: 'profile',
				executionTarget: null, agent: { type: 'default' },
			});
			sessionId = session.sessionId;
		} finally { await connection.close(); }
		let page = await workbench.openAgentsWindow(target.kind);
		const chat = () => page.locator(`[data-part="sessions"] .ash-native-chat-widget [data-session-id="${sessionId}"]:visible`);
		const chatRow = () => page.locator(`[data-item="ash:${sessionId}"] .ash-sessions-list-item`);
		const mode = (name: string) => page.locator('.ash-window-mode-control').getByRole('button', { name, exact: true });
		const slides = () => page.locator('[data-artifact-mode="slides"]:visible');
		const draft = 'Unsent Chat text';
		await writeFile(join(testWorkspace.directory, 'code-only.txt'), 'Code workspace change');
		await chatRow().press('Enter');
		await expect(chat()).toBeVisible();
		const editor = new Editor(chat());
		await editor.waitForEditorFocus();
		await editor.waitForTypeInEditor(draft);
		const original = (await editor.input.elementHandle())!;
		try {
			await new Workbench(page).switchAgentWindowMode('code');
			await expect(chat()).toBeHidden();
			await new Workbench(page).switchAgentWindowMode('chat');
			await expect(chat()).toBeVisible();
			await openBesideChat(application, link);
			await expect(slides()).toBeVisible();
			await expect(mode('Ash')).toHaveAttribute('aria-pressed', 'true');
			await expect(chatRow()).toHaveAttribute('aria-current', 'page');
			await editor.waitForEditorContents(text => text === draft);
			expect(await editor.input.evaluate((element, before) => element === before, original)).toBe(true);
			await expect(page.locator('[data-part="sessions"] .native-chat-composer:visible, [data-part="sessions"] .ash-sessions-workspace-picker:visible, [data-part="sessions"] .ash-chat-changes-pill:visible')).toHaveCount(0);
			await hideArtifactBesideChat(page);
			await expect(slides()).toBeHidden();
			expect(await editor.input.evaluate((element, before) => element === before, original)).toBe(true);
			await expect(editor.input).toBeFocused();
		} finally { await original.dispose(); }

		await openBesideChat(application, link);
		await expect(slides()).toBeVisible();
		page = await workbench.reopenAgentsWindow(application, page);
		await expect(slides()).toBeVisible();
		await expect(chat()).toBeVisible();
		await expect(chatRow()).toHaveAttribute('aria-current', 'page');
		await new Editor(chat()).waitForEditorContents(text => text === draft);
	});

	test('Docs, Sheets and Design retain Chat models, attachments and drafts apart from Code', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }) => {
		test.setTimeout(120_000);
		if (!('windows' in application)) throw new Error('Expected a Desktop profile');
		const provider = 'custom-artifact-draft-fixture';
		const codeModel = 'fixture-code';
		const root = await realpath(testWorkspace.directory);
		const profile = await application.evaluate(() => process.env.ASH_HOME!);
		const docsId = randomUUID(), sheetId = randomUUID();
		const designId = await writeCanvasFixture(profile, CanvasWorkspaceId.Design);
		const modes = [
			{ name: 'Docs', link: artifactLink(root, 'docs', docsId), body: '.ash-docs-workspace:visible', model: 'fixture-docs' },
			{ name: 'Sheets', link: artifactLink(root, 'sheet', sheetId), body: '.ash-sheets-editor:visible', model: 'fixture-sheet' },
			{ name: 'Design', link: artifactLink(root, 'canvas', designId), body: '[data-artifact-mode="design"]:visible', model: 'fixture-design' },
		] as const;
		const modelIds = [codeModel, ...modes.map(mode => mode.model)];
		let submitted = 0;
		await using server = createServer((request, response) => {
			if (request.method === 'GET') {
				response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: modelIds.map(id => ({ id })) }));
			} else {
				submitted++;
				response.writeHead(400).end();
			}
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('Missing model fixture port');
		const home = artifactFilesRoot(URI.file(profile)).fsPath;
		const docs = join(home, 'docs', docsId);
		await mkdir(docs, { recursive: true });
		await writeFile(join(docs, 'document.md'), 'Fixture document');
		const drafts = join(home, 'sheets');
		await mkdir(drafts, { recursive: true });
		await writeFile(join(drafts, `${sheetId}.json`), JSON.stringify({ kind: 'sheet', rows: [['Fixture sheet', '', '']] }));
		await writeFile(join(root, 'code-only.txt'), 'Code workspace change');

		const connection = await connectProfile(application, undefined, root, workbench.page);
		let sessionId: string;
		try {
			const { client } = connection;
			const config = await client.request(APP_SERVER_METHODS['config/read'], {});
			await client.request(APP_SERVER_METHODS['provider/configure'], {
				commandId: 'artifact-draft-provider', expectedRevision: config.revision,
				config: {
					connection: provider, provider, baseUrl: `http://127.0.0.1:${address.port}/v1`,
					custom: { name: 'Artifact draft fixtures', protocol: 'chatCompletions', order: 0, contextWindow: 272_000 },
					modelContext: Object.fromEntries(modelIds.map(id => [id, { contextWindow: 272_000 }])),
				},
			});
			await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: provider, apiKey: 'isolated-fixture-key' });
			const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'artifact-draft-chat', title: 'Artifact draft Chat', access: 'profile',
				executionTarget: null, agent: { type: 'default' },
			});
			sessionId = session.sessionId;
		} finally { await connection.close(); }
		const settings = await readUserSettings(workbench.page);
		await writeUserSettings(workbench.page, JSON.stringify({
			...JSON.parse(settings.content), 'models.hidden': modelIds.map(model => ({ provider, model, visible: true })),
		}), settings.revision);

		const page = await workbench.openAgentsWindow(target.kind);
		const modeButton = (name: string) => page.locator('.ash-window-mode-control').getByRole('button', { name, exact: true });
		const chat = page.locator(`[data-part="sessions"] .ash-native-chat-widget [data-session-id="${sessionId}"]:visible`);
		const code = page.locator('.ash-sessions-chat-slot.active:visible .ash-chat');
		const chatEditor = new Editor(chat);
		const codeEditor = new Editor(code);
		const codeProject = code.locator('.ash-sessions-workspace-picker');
		const modelButton = (surface: typeof chat) => surface.locator('.ash-chat-input-model-action');
		const chooseModel = async (surface: typeof chat, model: string) => {
			await modelButton(surface).press('ArrowDown');
			const picker = page.getByRole('dialog', { name: '选择聊天模型', exact: true });
			await expandChatModelList(picker);
			const auto = picker.getByRole('switch', { name: '自动', exact: true });
			if (await auto.isVisible() && await auto.isChecked()) await auto.press('Space');
			await picker.getByRole('menuitemradio', { name: model, exact: true }).click();
			await expect(modelButton(surface)).toHaveText(model);
			if (await picker.isVisible()) await page.keyboard.press('Escape');
		};
		const expectDraft = async (editor: Editor, tokens: readonly string[]) => {
			await editor.waitForEditorContents(text => text.replaceAll('\uFFFC', ' ').replace(/\s+/gu, ' ').trim() === tokens.join(' '));
		};
		const expectFiles = async (surface: typeof chat, names: readonly string[]) => {
			await expect.poll(async () => (await surface.locator('.ash-chat-code-reference').allTextContents()).sort()).toEqual([...names].sort());
		};

		await page.locator('[data-action-id="sessions.open.artifacts"] > .ash-sessions-activity-item').click();
		for (const key of [`docs:${docsId}`, `sheet:${sheetId}`, `canvas:${designId}`]) {
			await expect(page.locator(`[data-artifact-workspace="${key}"]`)).toBeVisible();
		}
		await page.locator(`[data-item="ash:${sessionId}"] .ash-sessions-list-item`).press('Enter');
		await expect(chat).toBeVisible();
		const original = (await chatEditor.input.elementHandle())!;
		try {
			await modeButton('Code').click();
			const project = basename(root);
			await page.locator('.ash-sessions-chat-slot.active:visible')
				.getByRole('group', { name: '最近打开的项目', exact: true })
				.getByRole('button', { name: project, exact: true }).click();
			await expect(codeProject).toHaveText(project);
			await chooseModel(code, codeModel);
			await codeEditor.waitForEditorFocus();
			await codeEditor.waitForTypeInEditor('Code-only draft');
			await addFile(page, code, 'code-draft.txt');
			const chatTokens: string[] = [];
			const chatFiles: string[] = [];
			for (const artifact of modes) {
				await test.step(`Keep Chat state from ${artifact.name}`, async () => {
					await modeButton('Ash').click();
					await expect(chat).toBeVisible();
					await openBesideChat(application, artifact.link);
					const body = page.locator(artifact.body);
					await expect(body).toBeVisible();
					await expect(chat.locator('.ash-sessions-workspace-picker, .ash-chat-changes-pill').filter({ visible: true })).toHaveCount(0);
					expect(await chatEditor.input.evaluate((element, before) => element === before, original)).toBe(true);
					await chooseModel(chat, artifact.model);
					const text = `${artifact.name}-draft`;
					const file = `${artifact.name.toLowerCase()}-draft.txt`;
					await chatEditor.waitForEditorFocus();
					await page.keyboard.press('ControlOrMeta+End');
					await chatEditor.waitForTypeInEditor(` ${text} `);
					await addFile(page, chat, file);
					chatTokens.push(text);
					chatFiles.push(file);
					await hideArtifactBesideChat(page);
					await expect(body).toBeHidden();
					expect(await chatEditor.input.evaluate((element, before) => element === before, original)).toBe(true);
					await expect(modelButton(chat)).toHaveText(artifact.model);
					await expectDraft(chatEditor, chatTokens);
					await expectFiles(chat, chatFiles);
					await modeButton('Code').click();
					await expect(chat).toBeHidden();
					await expect(codeProject).toHaveText(project);
					await expect(modelButton(code)).toHaveText(codeModel);
					await expectDraft(codeEditor, ['Code-only draft']);
					await expectFiles(code, ['code-draft.txt']);
				});
			}
			await modeButton('Ash').click();
			await expect(modelButton(chat)).toHaveText(modes.at(-1)!.model);
			await expectDraft(chatEditor, chatTokens);
			await expectFiles(chat, chatFiles);
			expect(submitted).toBe(0);
		} finally { await original.dispose(); }
	});

	test('Design keeps its preview alongside an unsent Agent draft', { tag: ['@electron-app-server'] }, async ({ target, workbench }) => {
		const page = await workbench.openAgentsWindow(target.kind);
		await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
		const design = page.locator('[data-artifact-mode="design"]:visible');
		await design.getByRole('button', { name: '代码', exact: true }).click();
		await design.getByRole('button', { name: '预览 HTML', exact: true }).click();
		await expect(design.getByTitle('运行预览', { exact: true })).toBeVisible();
		const source = await design.locator('.ash-design-code-source textarea').inputValue();
		expect(source).toContain('<html');
		await page.locator('[data-action-id="sessions.artifacts.startChat"] button').press('Enter');
		const draft = page.locator('[data-part="sessions"] .ash-native-chat-widget:visible');
		const editor = new Editor(draft);
		await editor.waitForEditorFocus();
		const prompt = '修改附带的 Design HTML';
		await editor.waitForTypeInEditor(prompt);
		await addFile(page, draft, 'design.html', source);
		await expect(page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash' })).toHaveAttribute('aria-pressed', 'true');
		await expect(design).toBeVisible();
		await expect(design.locator('iframe.ash-design-html-preview')).toHaveJSProperty('srcdoc', source);
		await expect(draft.locator('.ash-chat-input-editor')).toContainText(prompt);
		await expect(draft).toContainText('design.html');
	});
});

test('Sessions mode and page-tab activation reuse Parts while retaining the conversation and dirty document', async ({ target, workbench, testWorkspace }) => {
	const codePage = await workbench.openAgentsWindow(target.kind, 'code');
	await new QuickAccess(codePage).runCommand('workbench.action.chat.newChat');
	// Only the connected desktop project can select a recent workspace folder.
	if (target.kind === 'electron' && target.appServerMode === 'required') {
		const recent = codePage.getByRole('group', { name: 'Recent projects', exact: true });
		const projectName = basename(testWorkspace.directory);
		await recent.getByRole('button', { name: projectName, exact: true }).click();
		await expect(codePage.locator('.ash-sessions-workspace-picker:visible')).toHaveText(projectName);
	}
	const chat = new Editor(codePage.locator('.ash-sessions-chat-slot.active:visible'));
	await chat.waitForEditorFocus();
	await chat.waitForTypeInEditor('Retained conversation draft');
	await new QuickAccess(codePage).runCommand('workbench.action.files.newUntitledFile');
	const document = new Editor(codePage.locator('[data-part="editor"]'));
	await document.waitForEditorFocus();
	await document.waitForTypeInEditor('Retained dirty document');
	const page = await new Workbench(codePage).switchAgentWindowMode('chat');
	const navigation = page.locator('.ash-sessions-activity-content');
	const selectors = ['[data-part="sidebar"]', '[data-part="sessions"]', '[data-part="editor"]:not(.ash-sessions-chat-grid)', '[data-part="auxiliarybar"].ash-desktop-auxiliarybar'];
	const parts = await Promise.all(selectors.map(selector => page.locator(selector).elementHandle()));
	await navigation.getByRole('button', { name: 'Your library', exact: true }).click();
	const creatorNavigation = page.locator('.ash-library-home');
	await expect(creatorNavigation).toBeVisible();
	const sidebarContent = page.locator('[data-part="sidebar"] [data-view-container-id]:visible');
	const retainedSidebar = await sidebarContent.elementHandle();
	await creatorNavigation.getByRole('button', { name: 'Design', exact: true }).focus();
	await page.keyboard.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Design/);
	await page.keyboard.press('Escape');
	await expect(creatorNavigation.getByRole('button', { name: 'Design', exact: true })).toBeFocused();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	expect(await sidebarContent.evaluate((element, retained) => element === retained, retainedSidebar)).toBe(true);
	await new QuickAccess(page).runCommand('sessions.artifacts.toggleDetails');
	await expect(page.locator('[data-part="auxiliarybar"]')).toContainText('Page');
	await navigation.getByRole('button', { name: 'Projects', exact: true }).click();
	await navigation.getByRole('button', { name: 'Your library', exact: true }).click();
	await expect(navigation.getByRole('button', { name: 'Your library', exact: true })).toHaveAttribute('aria-current', 'page');
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	expect(await sidebarContent.evaluate((element, retained) => element === retained, retainedSidebar)).toBe(true);
	await navigation.getByRole('button', { name: 'Projects', exact: true }).focus();
	await navigation.getByRole('button', { name: 'Projects', exact: true }).press('Enter');
	await expect(navigation.getByRole('button', { name: 'Projects', exact: true })).toHaveAttribute('aria-current', 'page');
	await expect(page.locator('.ash-projects')).toBeVisible();
	await expect(page.locator('[data-part="sidebar"]')).toBeVisible();
	await expect(page.locator('[data-part="auxiliarybar"]')).toBeHidden();
	for (const [index, part] of parts.entries()) {
		try { expect(await page.locator(selectors[index]).evaluate((element, original) => element === original, part)).toBe(true); }
		finally { await part!.dispose(); }
	}
	expect(await new Workbench(page).switchAgentWindowMode('code')).toBe(codePage);
	await chat.waitForEditorContents(text => text === 'Retained conversation draft');
	await document.waitForEditorContents(text => text === 'Retained dirty document');
	await expect(codePage.getByRole('dialog', { name: 'Save Changes', exact: true })).toHaveCount(0);
	await retainedSidebar!.dispose();
	await document.input.focus();
	await new QuickAccess(codePage).runCommand('workbench.action.closeActiveEditor');
	await codePage.getByRole('dialog', { name: 'Save Changes', exact: true }).getByRole('button', { name: "Don't Save", exact: true }).click();
});

test('Sessions Artifacts retains Design and Slides canvases independently', async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
	const creator = page.locator('.ash-library');
	const artifactHeader = page.locator('.ash-artifact-editor-header:visible');
	await expect(creator.locator('.ash-new-artifact-button')).toHaveCount(7);
	await expect(artifactHeader).toHaveCount(0);
	await expect(page.locator('[data-part="sidebar"]')).toBeVisible();
	await expect(page.locator('[data-part="customview"] .ash-library')).toBeVisible();
	await expect(page.locator('[data-part="creator"], [data-part="projects"]')).toHaveCount(0);
	await expect(page.locator('[data-part="auxiliarybar"]')).toBeHidden();
	const design = creator.getByRole('button', { name: 'Design', exact: true });
	await design.focus();
	await page.keyboard.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Each|Design/);
	await page.keyboard.press('Escape');
	await expect(design).toBeFocused();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	await expect(artifactHeader.getByRole('heading')).toBeHidden();
	const strip = page.locator('[data-part="titlebar"] .ash-sessions-titlebar-editor-region > .ash-editor-tab-strip-hosted');
	await expect(strip.getByRole('tab', { selected: true })).toHaveText('Untitled design');
	await expect(strip.getByRole('button', { name: 'Add Tab', exact: true })).toBeVisible();
	await page.screenshot({ path: test.info().outputPath('design-single-tab.png') });
	await expect(page.locator('[data-part="sidebar"]')).toBeVisible();
	await expect(page.locator('[data-part="sessions"]')).toBeHidden();
	let workspace = page.locator('.ash-artifacts-workspace:visible');
	let canvas = workspace.getByRole('region', { name: 'Design canvas' });
	await canvas.press('r');
	await canvas.press('+');
	const world = canvas.locator('.ash-canvas-world');
	await expect(world.locator('.ash-canvas-surface')).toBeVisible();
	const transform = await world.evaluate(element => (element as HTMLElement).style.transform);
	const artifacts = page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true });
	await artifacts.click();
	await expect(artifactHeader).toHaveCount(0);
	await expect(artifacts).toBeFocused();
	await artifacts.press('Enter');
	await expect(creator).toBeFocused();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
	workspace = page.locator('.ash-artifacts-workspace:visible');
	canvas = workspace.getByRole('region', { name: 'Design canvas' });
	await expect(canvas.locator('[data-shape-id]')).toHaveCount(0);
	await canvas.getByRole('button', { name: 'Blank', exact: true }).click();
	await expect(canvas.locator('[data-shape-id]').first()).toBeVisible();
	await expect(page.locator('[data-part="sidebar"]')).toBeVisible();
	const tabs = strip.getByRole('tab');
	await expect(tabs).toHaveCount(2);
	await tabs.first().click();
	await expect(strip.getByRole('tab', { selected: true })).toHaveText('Untitled design');
	canvas = page.locator('.ash-artifacts-workspace:visible').getByRole('region', { name: 'Design canvas' });
	await expect(canvas.locator('[data-shape-id]')).toHaveCount(1);
	await expect.poll(() => world.evaluate(element => (element as HTMLElement).style.transform)).toBe(transform);
	await canvas.press('ControlOrMeta+z');
	await expect(canvas.locator('[data-shape-id]')).toHaveCount(0);
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
	await page.setViewportSize({ width: 620, height: 860 });
	await expect(creator).toHaveClass(/narrow/);
	const row = creator.locator('.ash-new-artifact');
	const tiles = row.locator('.ash-new-artifact-button');
	expect(await tiles.evaluateAll(nodes => new Set(nodes.map(node => node.getBoundingClientRect().top)).size)).toBe(1);
	await row.getByRole('button', { name: 'Scroll right' }).click();
	await expect(row.getByRole('button', { name: 'Scroll left' })).toBeVisible();
	await tiles.last().focus();
	await expect(tiles.last()).toBeInViewport({ ratio: 1 });
	await expect(design).toHaveCSS('min-width', '0px');
});

test('Sessions Artifacts resets side panel widths and retains them across page changes and reopening', async ({ application, target, workbench }) => {
	let page = await workbench.openAgentsWindow(target.kind);
	const resize = async (width: number) => {
		let contentWidth = width;
		if ('windows' in application) {
			const window = await application.browserWindow(page);
			try {
				contentWidth = await window.evaluate((window, width) => {
					window.setSize(width, 800);
					return window.getContentSize()[0];
				}, width);
			} finally { await window.dispose(); }
		} else {
			await page.setViewportSize({ width, height: 800 });
		}
		await expect.poll(async () => Math.abs(await page.evaluate(() => window.innerWidth) - contentWidth)).toBeLessThanOrEqual(1);
	};
	await resize(1440);
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	await startArtifactChat(page);
	await new QuickAccess(page).runCommand('workbench.sessions.sidebar.designLayers');
	await new QuickAccess(page).runCommand('sessions.artifacts.toggleDetails');
	const sidebar = () => page.locator('[data-part="sidebar"]');
	const leftSash = sidebar().locator('xpath=../../..').locator(':scope > .ash-sash:not(.ash-sash-disabled):visible').first();
	const details = () => page.locator('[data-part="auxiliarybar"].ash-editor-docked-auxiliarybar');
	const rightSash = page.locator('.ash-editor-docked-auxiliarybar-sash:visible').last();
	const panelWidths = async () => Promise.all([sidebar(), details()].map(part => part.evaluate(element => Math.round(element.getBoundingClientRect().width))));
	await expect(details()).toBeVisible();
	// Establish the reset baseline after explicitly activating the tool view.
	await leftSash.dblclick();
	await rightSash.dblclick();
	const initialWidths = await panelWidths();
	await resize(1100);
	await expect(sidebar()).toBeVisible();
	await expect(page.locator('[data-part="sessions"]')).toBeVisible();
	await resize(1440);
	await expect.poll(panelWidths).toEqual(initialWidths);
	await leftSash.focus();
	await leftSash.press('ArrowRight');
	await expect.poll(panelWidths).not.toEqual(initialWidths);
	await leftSash.dblclick();
	await rightSash.focus();
	await rightSash.press('ArrowLeft');
	await rightSash.dblclick();
	await expect.poll(panelWidths).toEqual(initialWidths);
	const canvas = page.locator('.ash-artifacts').getByRole('region', { name: 'Design canvas' });
	await canvas.press('t'); await canvas.locator('.ash-canvas-viewport').click({ position: { x: 200, y: 100 } }); await page.keyboard.press('Escape');
	const text = page.locator('[data-part="auxiliarybar"]').getByRole('textbox', { name: 'Text content', exact: true });
	await text.fill('A long dashboard headline whose complete layer name needs more room');
	await text.press('Tab');
	// Reset uses the window's default sidebar width even when a layer name overflows.
	await leftSash.press('ArrowRight');
	await expect.poll(async () => (await panelWidths())[0]).toBeGreaterThan(initialWidths[0]!);
	await leftSash.dblclick();
	await expect.poll(panelWidths).toEqual(initialWidths);
	await canvas.press('ControlOrMeta+z');
	await canvas.press('ControlOrMeta+z');
	await expect(canvas.locator('[data-shape-id]')).toHaveCount(0);
	await leftSash.dblclick();
	await rightSash.dblclick();
	await expect.poll(panelWidths).toEqual(initialWidths);
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	await expect.poll(panelWidths).toEqual(initialWidths);
	await leftSash.focus();
	await leftSash.press('ArrowRight');
	const resized = await panelWidths();
	page = await workbench.reopenAgentsWindow(application, page);
	await resize(1440);
	await expect(page.getByRole('region', { name: 'Design canvas', exact: true })).toBeVisible();
	await expect.poll(panelWidths).toEqual(resized);
});

test('Sessions Artifacts uses Chinese mode names, actions and keyboard help', async ({ application, target, workbench, restartWorkbench }, testInfo) => {
	await workbench.quickaccess.runCommand('workbench.action.configureLocale');
	const language = workbench.page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
	await language.fill('简体中文');
	await language.press('Enter');
	({ workbench, application } = await restartWorkbench());
	const page = await workbench.openAgentsWindow(target.kind);
	const navigation = page.locator('.ash-sessions-activity-content');
	const artifacts = navigation.getByRole('button', { name: '资源库', exact: true });
	const creator = page.locator('.ash-artifacts');
	const home = page.locator('.ash-library-home');
	const header = page.locator('.ash-artifact-editor-header:visible');
	const help = page.locator('.ash-accessible-view-content');
	const commands = new QuickAccess(page);
	const entries = [
		['sessions.newSession', 'add-large'],
		['sessions.open.projects', 'projects'],
		['sessions.open.customize', 'briefcase'],
	] as const;
	await expect(artifacts.locator('.ash-icon-library')).toBeVisible();
	await artifacts.click();
	await expect(artifacts).toHaveAttribute('aria-current', 'page');
	await expect(artifacts.locator('.ash-icon-library')).toBeVisible();
	for (const [id, outline] of entries) {
		const entry = navigation.locator(`[data-action-id="${id}"] .ash-sessions-activity-item`);
		await expect(entry).toHaveAccessibleName(/\S/u);
		await expect(entry.locator(`.ash-icon-${outline}`)).toBeVisible();
		await entry.press('Enter');
		await expect(entry).toHaveAttribute('aria-current', 'page');
		const icon = entry.locator(`.ash-icon-${outline}`);
		await expect(icon).toBeVisible();
		const font = await icon.evaluate(async element => {
			const style = getComputedStyle(element, '::before');
			const faces = await element.ownerDocument.fonts.load(`${style.fontWeight} ${style.fontSize} ${style.fontFamily}`, element.getAttribute('data-ash-icon-character')!);
			return faces.map(face => face.family);
		});
		expect(font).toEqual(['Ash UI Variable']);
		await navigation.screenshot({ path: testInfo.outputPath(`${outline}.png`) });
		await artifacts.click();
		await expect(entry).not.toHaveAttribute('aria-current', 'page');
		await expect(entry.locator(`.ash-icon-${outline}`)).toBeVisible();
	}
	for (const title of ['文档', '幻灯片', '设计']) { await expect(home.getByRole('button', { name: title, exact: true })).toBeVisible(); }
	await home.getByRole('button', { name: '幻灯片', exact: true }).press('Alt+F1');
	await expect(help).toHaveValue(/在 Artifacts 中，打开「新建」可选择作品类型/u);
	await page.keyboard.press('Escape');
	await commands.runCommand('sessions.artifacts.open.slides');
	const pages = creator.locator('.ash-index-rail-marks > span');
	const addSlide = header.getByRole('button', { name: '添加幻灯片', exact: true });
	await creator.getByRole('button', { name: '空白', exact: true }).click();
	await header.getByRole('button', { name: '视图', exact: true }).click();
	const thumbnails = page.getByRole('menuitemcheckbox', { name: '幻灯片缩略图' });
	if (await thumbnails.isChecked()) await thumbnails.click();
	else await page.keyboard.press('Escape');
	await addSlide.click();
	await expect(pages).toHaveCount(2);
	await addSlide.click();
	await expect(pages).toHaveCount(3);
	await expect(pages.last()).toHaveClass('active');
	await creator.locator('.ash-index-rail summary').press('Enter');
	await expect(creator.getByRole('navigation', { name: '幻灯片缩略图' }).locator('[aria-current="page"]')).toBeFocused();
	await page.keyboard.press('Escape');
	const showProperties = header.getByRole('button', { name: '显示画布属性', exact: true });
	await showProperties.press('Enter');
	const slideProperties = page.locator('[data-part="auxiliarybar"] [data-view-id="workbench.sessions.auxiliaryBar.slidesProperties.view"]');
	const background = slideProperties.getByRole('button', { name: '幻灯片背景', exact: true });
	await background.press('Alt+F1');
	await expect(help).toHaveValue(/^幻灯片属性\n/u);
	await page.keyboard.press('Escape');
	await expect(background).toBeFocused();
	await header.getByRole('button', { name: '隐藏画布属性', exact: true }).press('Enter');
	await expect(slideProperties).toBeHidden();
	await artifacts.press('Enter');
	await expect(home).toBeVisible();
	await expect(header).toHaveCount(0);
	await commands.runCommand('sessions.artifacts.open.design');
	const activeTab = page.locator('[data-part="titlebar"]').getByRole('tab', { selected: true });
	await expect(activeTab).toHaveText('未命名设计');
	await expect(creator.locator('[data-artifact-mode="design"] .ash-artifacts-workspace-navigation')).toHaveCount(0);
	const canvas = page.getByRole('region', { name: '设计画布', exact: true });
	await canvas.press('r');
	await canvas.press('Escape');
	await canvas.press('Shift+F10');
	for (const label of ['添加画板 (F)', '导入图片']) {
		await expect(page.getByRole('menu').getByRole('menuitem', { name: label, exact: true })).toBeEnabled();
	}
	await expect(page.getByRole('menu').getByRole('menuitem', { name: /^(保存副本|导出)/u })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await artifacts.press('Enter');
	await expect(home).toBeVisible();
	await commands.runCommand('sessions.artifacts.open.slides');
	await expect(activeTab).toHaveText('未命名幻灯片');
	await showProperties.press('Alt+F1');
	await expect(help).toHaveValue(/窗口顶栏显示已打开的作品标签[\s\S]*属性按钮可打开当前作品的属性面板[\s\S]*点击「资源库」可返回目录/u);
	await page.keyboard.press('Escape');
	await expect(showProperties).toBeFocused();
	await page.locator('[data-action-id="sessions.artifacts.startChat"] button').press('Enter');
	await hideArtifactBesideChat(page);
	await expect(header).toHaveCount(0);
});

test('Sessions Design vector booleans keep editable operands, holes, history and exported paths', async ({ target, workbench }, testInfo) => {
	let page = await workbench.openAgentsWindow(target.kind);
	await openDesignWithProperties(page);
	let canvas = page.getByRole('region', { name: 'Design canvas', exact: true });
	let properties = page.locator('[data-part="auxiliarybar"]');
	const field = async (name: string, value: string): Promise<void> => {
		const input = properties.getByRole('spinbutton', { name, exact: true });
		await input.fill(value);
		await input.press('Tab');
	};
	await canvas.press('r');
	await field('X', '0');
	await field('Y', '0');
	await field('Width', '200');
	await field('Height', '160');
	await canvas.press('e');
	await field('X', '50');
	await field('Y', '40');
	await field('Width', '100');
	await field('Height', '80');
	await canvas.press('ControlOrMeta+a'); await properties.getByRole('button', { name: 'Subtract selection', exact: true }).click();
	const result = () => canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id] > path');
	await expect(result()).toHaveCount(1); await expect(result()).not.toHaveAttribute('d', '');
	const original = await result().getAttribute('d');
	const inside = async (x: number, y: number): Promise<boolean> => result().evaluate((path, point) => (path as SVGGeometryElement).isPointInFill(new DOMPoint(point.x, point.y)), { x, y });
	expect(await inside(10, 10)).toBe(true); expect(await inside(100, 80)).toBe(false);
	await canvas.press('Tab'); await field('Width', '180'); await expect(result()).not.toHaveAttribute('d', original!);
	await canvas.press('ControlOrMeta+z'); await expect(result()).toHaveAttribute('d', original!);
	await canvas.press('ControlOrMeta+a');
	await new QuickAccess(page).runCommand('workbench.sessions.sidebar.designLayers');
	await page.locator('.ash-design-layers').getByRole('tree', { name: 'Layers', exact: true }).press('Alt+Shift+u'); await expect.poll(() => inside(100, 80)).toBe(true);
	await properties.getByRole('button', { name: 'Intersect selection', exact: true }).click(); expect(await inside(10, 10)).toBe(false); expect(await inside(100, 80)).toBe(true);
	await properties.getByRole('button', { name: 'Exclude selection', exact: true }).click(); expect(await inside(100, 80)).toBe(false);
	await canvas.press('ControlOrMeta+e');
	// Flattening must preserve both the painted ring and the transparent hole.
	const layer = canvas.locator('.ash-canvas-surface');
	await expect(layer).toBeVisible();
	expect(await layer.evaluate((element: HTMLCanvasElement) => {
		const box = element.getBoundingClientRect();
		const transform = element.parentElement!.querySelector<SVGSVGElement>('.ash-sessions-design-shapes')!.getScreenCTM()!;
		return [[10, 10], [100, 80]].map(([x, y]) => {
			const point = new DOMPoint(x, y).matrixTransform(transform);
			return element.getContext('2d')!.getImageData((point.x - box.x) * element.width / box.width, (point.y - box.y) * element.height / box.height, 1, 1).data[3] > 0;
		});
	})).toEqual([true, false]);
	await expect(properties.getByRole('combobox', { name: 'Contour', exact: true }).locator('option')).toHaveCount(2);
	await properties.getByRole('combobox', { name: 'Contour', exact: true }).selectOption('1');
	const anchor = properties.getByRole('spinbutton', { name: 'Anchor X', exact: true }); const before = Number(await anchor.inputValue());
	await canvas.press('ArrowRight'); await expect(anchor).toHaveValue(String(before + 1));
	await canvas.press('ControlOrMeta+z'); await expect(anchor).toHaveValue(String(before));
	await page.screenshot({ path: testInfo.outputPath('design-vector-booleans.png') });
	if (target.kind === 'browser') {
		await reopenOutlinedDesign(page, 'vectors.ash');
		await canvas.press('Tab'); await expect(properties.getByRole('combobox', { name: 'Contour', exact: true }).locator('option')).toHaveCount(2);
	}
	await canvas.getByRole('button', { name: 'Code', exact: true }).click();
	const code = await canvas.getByRole('textbox', { name: 'Generated code', exact: true }).inputValue();
	expect(code).toContain('"subpaths"'); expect(code).toContain('fill-rule="nonzero"');
	expect(code).toContain('<path');
});

test('Sessions Design edits four gradient types, canvas stops and paint stacks through save and reopen', async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await openDesignWithProperties(page);
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = page.locator('[data-part="auxiliarybar"]');
	const field = async (name: string, value: string): Promise<void> => {
		const input = properties.getByRole('spinbutton', { name, exact: true });
		await input.fill(value);
		await input.press('Tab');
	};
	await canvas.press('r');
	await field('X', '100');
	await field('Y', '100');
	await field('Width', '240');
	await field('Height', '160');
	await paintColor(page, '#ff0000');
	const type = properties.getByRole('combobox', { name: 'Fill type', exact: true });
	await type.selectOption('linear');
	const surface = canvas.locator('.ash-canvas-surface');
	await expect(surface).toBeVisible();
	const colors = () => surface.evaluate((node: HTMLCanvasElement) => {
		const scale = node.width / parseFloat(node.style.width);
		const ctx = node.getContext('2d')!;
		return [[112, 112], [160, 150], [220, 180], [270, 210], [325, 245]].map(([x, y]) =>
			Array.from(ctx.getImageData((x - parseFloat(node.style.left)) * scale, (y - parseFloat(node.style.top)) * scale, 1, 1).data));
	});
	await expect(canvas.locator('[data-gradient-stop]')).toHaveCount(2);
	await expect.poll(async () => new Set((await colors()).map(color => color.join())).size).toBeGreaterThan(1);
	await properties.getByRole('button', { name: 'Add gradient stop', exact: true }).click(); await field('Gradient stop position (%)', '50'); await paintColor(page, '#0000ff');
	const stops = properties.getByRole('combobox', { name: 'Gradient stop', exact: true }); await expect(stops.locator('option')).toHaveCount(3);
	await canvas.press('ArrowRight'); await expect(properties.getByRole('spinbutton', { name: 'Gradient stop position (%)', exact: true })).toHaveValue('51');
	const handle = canvas.locator('[data-gradient-stop]').nth(1), box = await handle.boundingBox(); expect(box).toBeTruthy();
	await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2); await page.mouse.down(); await page.mouse.move(box!.x + box!.width / 2 + 24, box!.y + box!.height / 2, { steps: 4 }); await page.mouse.up();
	await expect(properties.getByRole('spinbutton', { name: 'Gradient stop position (%)', exact: true })).toHaveValue('61'); await canvas.press('ControlOrMeta+z'); await expect(properties.getByRole('spinbutton', { name: 'Gradient stop position (%)', exact: true })).toHaveValue('51');
	for (const next of ['radial', 'angular', 'diamond']) {
		const previous = await colors();
		await type.selectOption(next);
		await expect.poll(colors).not.toEqual(previous);
	}
	await field('Gradient start X (%)', '50'); await field('Gradient start Y (%)', '50'); await field('Gradient end X (%)', '100'); await field('Gradient end Y (%)', '50'); await field('Gradient axis X (%)', '50'); await field('Gradient axis Y (%)', '100');
	await properties.getByRole('button', { name: 'Duplicate fill', exact: true }).click(); await field('Paint opacity (%)', '35'); await properties.getByRole('combobox', { name: 'Fill blend mode', exact: true }).selectOption('screen');
	await properties.getByRole('button', { name: 'Move fill down', exact: true }).click(); await expect(properties.getByRole('combobox', { name: 'Fill layer', exact: true }).locator('option')).toHaveCount(2);
	const stack = await colors();
	const visible = properties.getByRole('checkbox', { name: 'Fill visible', exact: true });
	await visible.uncheck();
	await expect(visible).not.toBeChecked();
	await visible.check();
	if (target.kind === 'browser') { await reopenOutlinedDesign(page, 'gradients.ash'); await canvas.press('Tab'); }
	await expect(type).toHaveValue('diamond'); await expect(stops.locator('option')).toHaveCount(3);
	await expect(properties.getByRole('combobox', { name: 'Fill layer', exact: true }).locator('option')).toHaveCount(2);
	await expect.poll(colors).toEqual(stack);
	const paintedBox = await canvas.locator('.ash-sessions-design-shapes > [data-shape-id]').boundingBox(); expect(paintedBox).toBeTruthy();
	const corner = await paintPixel(page, paintedBox!.x + 12, paintedBox!.y + 12); expect(corner.slice(0, 3)).toEqual([255, 255, 255]);
	const center = await paintPixel(page, paintedBox!.x + paintedBox!.width / 2, paintedBox!.y + paintedBox!.height / 2); expect(center[0]).toBeGreaterThan(240); expect(center[1]).toBeLessThan(20); expect(center[2]).toBeLessThan(20);
	await page.screenshot({ path: testInfo.outputPath('design-gradients.png') });
	await canvas.getByRole('button', { name: 'Code', exact: true }).click(); const code = await canvas.getByRole('textbox', { name: 'Generated code', exact: true }).inputValue(); expect(code).toContain('data:image/png;base64,'); expect(code).toContain('mix-blend-mode: screen'); expect(code).toContain('"type": "diamond"');
});

test('Sessions Design smooths corners and preserves aligned strokes around holes through outlining and reopen', async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await openDesignWithProperties(page);
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = page.locator('[data-part="auxiliarybar"]');
	const field = async (name: string, value: string): Promise<void> => {
		const input = properties.getByRole('spinbutton', { name, exact: true });
		await input.fill(value);
		await input.press('Tab');
	};
	await canvas.press('r');
	await field('X', '0');
	await field('Y', '0');
	await field('Width', '200');
	await field('Height', '100');
	await properties.getByRole('button', { name: 'Convert to path', exact: true }).click();
	await canvas.press('Escape');
	await field('Node corner radius', '20');
	const plain = canvas.locator('.ash-sessions-design-shapes > path[data-shape-id]'); const circular = await plain.getAttribute('d');
	await properties.getByRole('button', { name: 'iOS smoothing (60%)', exact: true }).click();
	await expect(properties.getByRole('spinbutton', { name: 'Corner smoothing (%)', exact: true })).toHaveValue('60'); await expect(plain).not.toHaveAttribute('d', circular!);
	await canvas.press('ControlOrMeta+z'); await expect(plain).toHaveAttribute('d', circular!); await canvas.press('ControlOrMeta+Shift+z');
	await field('X', '100'); await field('Y', '100'); await page.screenshot({ path: testInfo.outputPath('design-corner-smoothing.png') }); await field('X', '0'); await field('Y', '0');
	await field('Node corner radius', '0');
	await canvas.press('e'); await field('X', '50'); await field('Y', '25'); await field('Width', '100'); await field('Height', '50');
	await canvas.press('ControlOrMeta+a'); await properties.getByRole('button', { name: 'Subtract selection', exact: true }).click(); await canvas.press('ControlOrMeta+e');
	await field('Stroke width', '10'); const alignment = properties.getByRole('combobox', { name: 'Stroke alignment', exact: true });
	const inside = (x: number, y: number) => plain.evaluate((path, p) => (path as SVGGeometryElement).isPointInFill(new DOMPoint(p.x, p.y)), { x, y });
	await alignment.selectOption('inside'); await expect(canvas.locator('path[clip-path]')).toHaveCount(1);
	await properties.getByRole('button', { name: 'Outline stroke', exact: true }).click();
	expect(await inside(-5, 50)).toBe(false); expect(await inside(5, 50)).toBe(true); expect(await inside(45, 50)).toBe(true); expect(await inside(55, 50)).toBe(false); expect(await inside(100, 50)).toBe(false);
	await canvas.press('ControlOrMeta+z'); await alignment.selectOption('outside'); await expect(canvas.locator('path[mask]')).toHaveCount(1);
	if (target.kind === 'browser') { await reopenOutlinedDesign(page, 'aligned.ash'); await canvas.press('Tab'); }
	await expect(alignment).toHaveValue('outside');
	await page.screenshot({ path: testInfo.outputPath('design-stroke-alignment.png') });
	await properties.getByRole('button', { name: 'Outline stroke', exact: true }).click();
	expect(await inside(-5, 50)).toBe(true); expect(await inside(5, 50)).toBe(false); expect(await inside(45, 50)).toBe(false); expect(await inside(55, 50)).toBe(true); expect(await inside(100, 50)).toBe(false);
	await canvas.press('ControlOrMeta+z'); await canvas.getByRole('button', { name: 'Code', exact: true }).click();
	const code = await canvas.getByRole('textbox', { name: 'Generated code', exact: true }).inputValue(); expect(code).toContain('maskUnits="userSpaceOnUse"'); expect(code).toContain('"strokeAlignment": "outside"');
});

test('Sessions Design edits independent arrow endpoints, preserves network endpoints and outlines exported tips', async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await openDesignWithProperties(page);
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = page.locator('[data-part="auxiliarybar"]'), viewport = canvas.locator('.ash-canvas-viewport');
	const field = async (name: string, value: string): Promise<void> => {
		const input = properties.getByRole('spinbutton', { name, exact: true });
		await input.fill(value);
		await input.press('Tab');
	};
	await canvas.press('p');
	await viewport.click({ position: { x: 100, y: 180 } });
	await viewport.click({ position: { x: 340, y: 180 } });
	await canvas.press('Enter');
	await canvas.press('v');
	await canvas.press('Tab');
	await field('Stroke width', '12');
	const start = properties.getByRole('combobox', { name: 'Start endpoint', exact: true }), end = properties.getByRole('combobox', { name: 'End endpoint', exact: true });
	await start.selectOption('round'); await end.selectOption('triangle-arrow');
	const group = canvas.locator('.ash-sessions-design-shapes > g[data-shape-id]'); const tips = group.locator(':scope > path[fill]:not([fill="none"])');
	const geometry = await tips.getAttribute('d'); await expect(tips).not.toHaveAttribute('d', '');
	const tipBounds = await tips.evaluate(path => { const b = (path as SVGGraphicsElement).getBBox(); return { x: b.x, y: b.y, width: b.width, height: b.height }; });
	const besideTip = { x: tipBounds.x + tipBounds.width - 1, y: tipBounds.y + tipBounds.height / 2 + 5 };
	expect(await group.locator('path[stroke]').evaluate((path, p) => (path as SVGGeometryElement).isPointInStroke(new DOMPoint(p.x, p.y)), besideTip)).toBe(false);
	await properties.getByRole('button', { name: 'Outline stroke', exact: true }).click();
	const outlined = canvas.locator('.ash-sessions-design-shapes > path[data-shape-id]');
	const outlinedBounds = await outlined.evaluate(path => { const b = (path as SVGGraphicsElement).getBBox(); return { x: b.x, y: b.y, width: b.width, height: b.height }; });
	expect(await outlined.evaluate((path, p) => (path as SVGGeometryElement).isPointInFill(new DOMPoint(p.x, p.y)), besideTip)).toBe(false);
	for (const key of ['x', 'y', 'width', 'height'] as const) { expect(Math.abs(tipBounds[key] - outlinedBounds[key])).toBeLessThan(.1); }
	await canvas.press('ControlOrMeta+z'); await expect(tips).toHaveAttribute('d', geometry!); await canvas.press('Escape');
	await end.selectOption('diamond-arrow'); await properties.getByRole('combobox', { name: 'Width profile', exact: true }).selectOption('both');
	await expect(end).toHaveValue('butt'); await end.selectOption('line-arrow'); await expect(properties.getByRole('combobox', { name: 'Width profile', exact: true })).toHaveValue('uniform');
	if (target.kind === 'browser') { await reopenOutlinedDesign(page, 'arrows.ash'); await canvas.press('Tab'); }
	await expect(end).toHaveValue('line-arrow');
	await properties.getByRole('button', { name: 'Convert to vector network', exact: true }).click();
	const node = properties.getByRole('combobox', { name: 'Path node', exact: true }); await node.selectOption({ value: '1' });
	const endpoint = properties.getByRole('combobox', { name: 'Endpoint style', exact: true }); await expect(endpoint).toHaveValue('line-arrow'); await endpoint.selectOption('reverse-triangle');
	await page.screenshot({ path: testInfo.outputPath('design-arrow-endpoints.png') });
	await canvas.getByRole('button', { name: 'Code', exact: true }).click(); const code = await canvas.getByRole('textbox', { name: 'Generated code', exact: true }).inputValue(); expect(code).toContain('"endpoint": "reverse-triangle"');
});

test('Sessions Design rounds editable nodes and previews signed offsets with holes and undo', async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await openDesignWithProperties(page);
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = page.locator('[data-part="auxiliarybar"]');
	const field = async (name: string, value: string): Promise<void> => {
		const input = properties.getByRole('spinbutton', { name, exact: true });
		await input.fill(value);
		await input.press('Tab');
	};
	await canvas.press('r');
	await field('X', '0');
	await field('Y', '0');
	await field('Width', '200');
	await field('Height', '100');
	await properties.getByRole('button', { name: 'Convert to path', exact: true }).click();
	await canvas.press('Escape'); await field('Node corner radius', '20');
	const artwork = canvas.locator('.ash-sessions-design-shapes > path[data-shape-id]');
	const inside = (x: number, y: number) => artwork.evaluate((path, p) => (path as SVGGeometryElement).isPointInFill(new DOMPoint(p.x, p.y)), { x, y });
	expect(await inside(1, 1)).toBe(false); expect(await inside(20, 20)).toBe(true);
	await canvas.press('Enter'); const nodes = properties.getByRole('combobox', { name: 'Path node', exact: true }); await expect(nodes.locator('option')).toHaveCount(4);
	await nodes.selectOption({ value: '0' }); await field('Node corner radius', '0'); expect(await inside(1, 1)).toBe(true);
	await canvas.press('ControlOrMeta+z'); expect(await inside(1, 1)).toBe(false);
	await canvas.press('Escape'); await field('Node corner radius', '0');
	const original = await artwork.getAttribute('d');
	await properties.getByRole('button', { name: 'Offset vector', exact: true }).click();
	await field('Offset amount', '10'); await expect(artwork).not.toHaveAttribute('d', original!); expect(await inside(-5, 50)).toBe(true);
	await properties.getByRole('button', { name: 'Cancel offset', exact: true }).click(); await expect(artwork).toHaveAttribute('d', original!);
	await properties.getByRole('button', { name: 'Offset vector', exact: true }).click(); await field('Offset amount', '-10');
	expect(await inside(5, 50)).toBe(false); expect(await inside(20, 50)).toBe(true);
	await canvas.press('Enter'); await expect(properties.getByRole('spinbutton', { name: 'Width', exact: true })).toHaveValue('180');
	await canvas.press('ControlOrMeta+z'); await expect(artwork).toHaveAttribute('d', original!);
	await properties.getByRole('button', { name: 'Offset vector', exact: true }).click(); await field('Offset amount', '10');
	await properties.getByRole('combobox', { name: 'Offset join', exact: true }).selectOption('round'); expect(await inside(-9, -9)).toBe(false);
	await properties.getByRole('combobox', { name: 'Offset join', exact: true }).selectOption('miter'); expect(await inside(-9, -9)).toBe(true);
	await field('Offset amount', '-1000'); await properties.getByRole('button', { name: 'Apply offset', exact: true }).click(); await expect(artwork).toHaveCount(0);
	await canvas.press('ControlOrMeta+z'); await expect(artwork).toHaveAttribute('d', original!);
	await canvas.press('Escape'); await canvas.press('e'); await field('X', '50'); await field('Y', '25'); await field('Width', '100'); await field('Height', '50');
	await canvas.press('ControlOrMeta+a'); await properties.getByRole('button', { name: 'Subtract selection', exact: true }).click(); await canvas.press('ControlOrMeta+e');
	await properties.getByRole('button', { name: 'Offset vector', exact: true }).click(); await field('Offset amount', '5');
	expect(await inside(100, 50)).toBe(false); expect(await inside(-3, 50)).toBe(true);
	await properties.getByRole('combobox', { name: 'Offset join', exact: true }).selectOption('round');
	await properties.getByRole('button', { name: 'Apply offset', exact: true }).click();
	if (target.kind === 'browser') { await reopenOutlinedDesign(page, 'offsets.ash'); }
	expect(await inside(100, 50)).toBe(false);
	await page.screenshot({ path: testInfo.outputPath('design-vector-offset.png') });
});

test('Sessions Design variable width supports canvas points, numeric editing, outlining and persistence', async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await openDesignWithProperties(page);
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = page.locator('[data-part="auxiliarybar"]'), viewport = canvas.locator('.ash-canvas-viewport');
	const field = async (name: string, value: string): Promise<void> => {
		const input = properties.getByRole('spinbutton', { name, exact: true });
		await input.fill(value);
		await input.press('Tab');
	};
	await canvas.press('p');
	await viewport.click({ position: { x: 100, y: 180 } });
	await viewport.click({ position: { x: 340, y: 180 } });
	await canvas.press('Enter');
	await canvas.press('v');
	await canvas.press('Tab');
	await field('Stroke width', '20');
	await properties.getByRole('combobox', { name: 'Width profile', exact: true }).selectOption('both');
	const points = properties.getByRole('combobox', { name: 'Width point', exact: true }); await expect(points.locator('option')).toHaveCount(3);
	await points.selectOption({ index: 1 }); await field('Width at point', '60');
	const ribbon = canvas.locator('.ash-sessions-design-shapes > g[data-shape-id] > path'); await expect(ribbon).toHaveCount(1);
	const wide = await ribbon.getAttribute('d');
	const center = canvas.locator('[data-width-handle="center"]').nth(1), bounds = (await center.boundingBox())!;
	await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2); await page.mouse.down(); await page.mouse.move(bounds.x + bounds.width / 2 + 40, bounds.y + bounds.height / 2, { steps: 4 }); await page.mouse.up();
	await expect.poll(async () => Number(await properties.getByRole('spinbutton', { name: 'Width point position (%)', exact: true }).inputValue())).toBeGreaterThan(60);
	await canvas.press('ControlOrMeta+z'); await expect(ribbon).toHaveAttribute('d', wide!);
	const side = canvas.locator('[data-width-handle="edge"]').nth(2), sideBounds = (await side.boundingBox())!;
	await page.mouse.move(sideBounds.x + sideBounds.width / 2, sideBounds.y + sideBounds.height / 2); await page.mouse.down(); await page.mouse.move(sideBounds.x + sideBounds.width / 2, sideBounds.y + sideBounds.height / 2 - 15, { steps: 4 }); await page.mouse.up();
	await expect(ribbon).not.toHaveAttribute('d', wide!); await canvas.press('ControlOrMeta+z'); await expect(ribbon).toHaveAttribute('d', wide!);
	await viewport.click({ position: { x: 160, y: 180 }, modifiers: ['Control'] }); await expect(points.locator('option')).toHaveCount(4);
	await canvas.press('Delete'); await expect(points.locator('option')).toHaveCount(3); await canvas.press('ControlOrMeta+z'); await expect(points.locator('option')).toHaveCount(4);
	if (target.kind === 'browser') { await reopenOutlinedDesign(page, 'widths.ash'); await canvas.press('Tab'); }
	await expect(points.locator('option')).toHaveCount(4);
	const ribbonBounds = await ribbon.evaluate(path => { const b = (path as SVGGraphicsElement).getBBox(); return { x: b.x, y: b.y, width: b.width, height: b.height }; });
	await properties.getByRole('button', { name: 'Outline stroke', exact: true }).click();
	const outlinedBounds = await canvas.locator('.ash-sessions-design-shapes > path[data-shape-id]').evaluate(path => { const b = (path as SVGGraphicsElement).getBBox(); return { x: b.x, y: b.y, width: b.width, height: b.height }; });
	for (const key of ['x', 'y', 'width', 'height'] as const) { expect(Math.abs(ribbonBounds[key] - outlinedBounds[key])).toBeLessThan(.1); }
	await expect(canvas.locator('.ash-sessions-design-shapes > path[data-shape-id]')).toHaveCount(1); await expect(properties.getByRole('spinbutton', { name: 'Stroke width', exact: true })).toHaveValue('0');
	await canvas.press('ControlOrMeta+z'); await expect(points.locator('option')).toHaveCount(4);
	await page.screenshot({ path: testInfo.outputPath('design-variable-width.png') });
});

test('Sessions Design branches shared vector nodes and paints network regions', async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await openDesignWithProperties(page);
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = page.locator('[data-part="auxiliarybar"]'), viewport = canvas.locator('.ash-canvas-viewport');
	await canvas.press('p');
	for (const position of [{ x: 140, y: 130 }, { x: 300, y: 130 }, { x: 220, y: 270 }, { x: 140, y: 130 }]) { await viewport.click({ position }); }
	await canvas.press('v'); await canvas.press('Tab'); await canvas.press('Enter');
	await properties.getByRole('button', { name: 'Convert to vector network', exact: true }).click();
	const nodes = properties.getByRole('combobox', { name: 'Path node', exact: true });
	await expect(nodes.locator('option')).toHaveCount(3);
	const anchors = canvas.locator('.ash-sessions-design-path-handle[data-path-point="anchor"]');
	await canvas.press('p'); await anchors.nth(0).click(); const viewportBox = (await viewport.boundingBox())!; await page.mouse.move(viewportBox.x + 80, viewportBox.y + 240); await page.mouse.down(); await page.mouse.move(viewportBox.x + 100, viewportBox.y + 260); await page.mouse.up();
	await expect(nodes.locator('option')).toHaveCount(4);
	await expect(properties.getByRole('combobox', { name: 'Network segment', exact: true }).locator('option')).toHaveCount(4);
	await canvas.press('Escape'); await canvas.press('v');
	await nodes.selectOption('0');
	const before = await canvas.locator('.ash-sessions-design-shapes > g[data-shape-id] > path').last().getAttribute('d');
	await canvas.press('ArrowRight');
	await expect(canvas.locator('.ash-sessions-design-shapes > g[data-shape-id] > path').last()).not.toHaveAttribute('d', before!);
	await canvas.press('ControlOrMeta+z');
	await expect(canvas.locator('.ash-sessions-design-shapes > g[data-shape-id] > path').last()).toHaveAttribute('d', before!);
	await properties.getByRole('checkbox', { name: 'Region filled', exact: true }).uncheck();
	await expect(canvas.locator('.ash-sessions-design-shapes > g[data-shape-id] > path').first()).toHaveAttribute('d', '');
	await canvas.press('ControlOrMeta+z'); await expect(properties.getByRole('checkbox', { name: 'Region filled', exact: true })).toBeChecked();
	await properties.getByRole('button', { name: 'Split segment', exact: true }).click(); await expect(nodes.locator('option')).toHaveCount(5);
	await properties.getByRole('spinbutton', { name: 'Segment start handle Y', exact: true }).fill('45'); await properties.getByRole('spinbutton', { name: 'Segment start handle Y', exact: true }).press('Tab');
	await expect(canvas.locator('[data-network-edge="0"][data-path-point="outgoing"]')).toHaveCount(1);
	const regionColor = properties.getByRole('textbox', { name: 'Region color', exact: true }); await regionColor.fill('#2266cc'); await regionColor.press('Tab');
	await expect(canvas.locator('.ash-sessions-design-shapes > g[data-shape-id] > path[fill="#2266cc"]')).toHaveCount(1);
	if (target.kind === 'browser') { await reopenOutlinedDesign(page, 'network.ash'); await canvas.press('Tab'); await expect(nodes.locator('option')).toHaveCount(5); await expect(regionColor).toHaveValue('2266CC'); }
	await page.screenshot({ path: testInfo.outputPath('design-vector-network.png') });
	await canvas.getByRole('button', { name: 'Code', exact: true }).click(); const code = await canvas.getByRole('textbox', { name: 'Generated code', exact: true }).inputValue(); expect(code).toContain('"network"'); expect(code).toContain('fill="#2266cc"');
});

test('Sessions Design connects crossings, merges anchors and previews simplification with atomic undo', async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await openDesignWithProperties(page);
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = page.locator('[data-part="auxiliarybar"]'), viewport = canvas.locator('.ash-canvas-viewport');
	await canvas.press('p');
	for (const position of [{ x: 120, y: 120 }, { x: 320, y: 320 }, { x: 120, y: 320 }, { x: 320, y: 120 }, { x: 120, y: 120 }]) { await viewport.click({ position }); }
	await canvas.press('v'); await canvas.press('Tab'); await canvas.press('Enter');
	const nodes = properties.getByRole('combobox', { name: 'Path node', exact: true }), segments = properties.getByRole('combobox', { name: 'Network segment', exact: true });
	await properties.getByRole('button', { name: 'Add intersection nodes', exact: true }).click();
	await expect(nodes.locator('option')).toHaveCount(5); await expect(segments.locator('option')).toHaveCount(6);
	await expect(properties.getByRole('combobox', { name: 'Fill region', exact: true }).locator('option')).toHaveCount(2);
	await canvas.press('ControlOrMeta+z'); await expect(nodes.locator('option')).toHaveCount(4);
	await canvas.press('p'); await viewport.click({ position: { x: 220, y: 220 } });
	await expect(nodes.locator('option')).toHaveCount(5); await expect(segments.locator('option')).toHaveCount(6);
	await canvas.press('v');
	const anchors = canvas.locator('.ash-sessions-design-path-handle[data-path-point="anchor"]');
	const junction = await anchors.evaluateAll(elements => {
		const points = elements.map(element => ({ index: element.getAttribute('data-path-node')!, rect: element.getBoundingClientRect() }));
		const x = (Math.min(...points.map(point => point.rect.x)) + Math.max(...points.map(point => point.rect.x))) / 2, y = (Math.min(...points.map(point => point.rect.y)) + Math.max(...points.map(point => point.rect.y))) / 2;
		return points.sort((a, b) => Math.hypot(a.rect.x - x, a.rect.y - y) - Math.hypot(b.rect.x - x, b.rect.y - y))[0].index;
	});
	await nodes.selectOption({ value: junction });
	await properties.getByRole('button', { name: 'Cut at node', exact: true }).click(); await expect(nodes.locator('option')).toHaveCount(8);
	await nodes.selectOption({ value: '7' }); await canvas.press('Shift+ArrowRight'); await canvas.press('Shift+ArrowRight');
	const from = (await anchors.nth(7).boundingBox())!, to = (await anchors.nth(Number(junction)).boundingBox())!;
	await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2); await page.mouse.down(); await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 5 }); await page.mouse.up();
	await expect(nodes.locator('option')).toHaveCount(7); await canvas.press('ControlOrMeta+z'); await expect(nodes.locator('option')).toHaveCount(8);
	await anchors.nth(0).click(); await anchors.nth(1).click({ modifiers: ['Shift'] });
	await properties.getByRole('button', { name: 'Merge selected nodes', exact: true }).click(); await expect(nodes.locator('option')).toHaveCount(7);
	await canvas.press('ControlOrMeta+z'); await expect(nodes.locator('option')).toHaveCount(8);
	await canvas.press('Escape'); await canvas.press('Escape'); await canvas.press('p');
	for (const position of [{ x: 100, y: 380 }, { x: 150, y: 380 }, { x: 200, y: 380 }, { x: 250, y: 380 }, { x: 300, y: 380 }]) { await viewport.click({ position }); }
	await canvas.press('Enter'); await canvas.press('v'); await canvas.press('Tab'); await canvas.press('Tab'); await canvas.press('Enter');
	await expect(nodes.locator('option')).toHaveCount(5);
	await properties.getByRole('button', { name: 'Simplify vector', exact: true }).click();
	const slider = properties.getByRole('slider', { name: 'Simplification', exact: true }); await expect(slider).toBeVisible();
	await slider.fill('60'); await expect(properties.getByRole('status').filter({ hasText: '5 → 2 points' })).toBeVisible();
	await expect(nodes.locator('option')).toHaveCount(5); // Preview never changes the saved document or its history.
	await slider.press('Escape'); await expect(slider).toBeHidden(); await expect(nodes.locator('option')).toHaveCount(5);
	await properties.getByRole('button', { name: 'Simplify vector', exact: true }).click(); await properties.getByRole('button', { name: 'Apply simplification', exact: true }).click(); await expect(nodes.locator('option')).toHaveCount(2);
	await canvas.press('ControlOrMeta+z'); await expect(nodes.locator('option')).toHaveCount(5);
	await nodes.selectOption({ value: '2' }); await canvas.press('Shift+Delete'); await expect(nodes.locator('option')).toHaveCount(4);
	await canvas.press('ControlOrMeta+z'); await expect(nodes.locator('option')).toHaveCount(5);
	await properties.getByRole('button', { name: 'Simplify vector', exact: true }).click(); await properties.getByRole('button', { name: 'Apply simplification', exact: true }).click();
	if (target.kind === 'browser') { await reopenOutlinedDesign(page, 'topology.ash'); }
	await page.screenshot({ path: testInfo.outputPath('design-vector-topology.png') });
});

test('Sessions Design resolves overlapping lines, self-crossing cubics and tangent contacts', async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await openDesignWithProperties(page);
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = page.locator('[data-part="auxiliarybar"]'), viewport = canvas.locator('.ash-canvas-viewport');
	const nodes = properties.getByRole('combobox', { name: 'Path node', exact: true }), segments = properties.getByRole('combobox', { name: 'Network segment', exact: true });
	const draw = async (points: { x: number; y: number; }[], closed = false): Promise<void> => {
		await canvas.press('p');
		for (const position of points) { await viewport.click({ position }); }
		if (!closed) { await canvas.press('Enter'); }
		await canvas.press('v');
		await canvas.press('Tab');
		await canvas.press('Enter');
	};
	const field = async (name: string, value: string): Promise<void> => {
		const input = properties.getByRole('spinbutton', { name, exact: true });
		await input.fill(value);
		await input.press('Tab');
	};
	await draw([{ x: 100, y: 150 }, { x: 300, y: 150 }, { x: 200, y: 150 }, { x: 400, y: 150 }]);
	await properties.getByRole('button', { name: 'Add intersection nodes', exact: true }).click();
	await expect(nodes.locator('option')).toHaveCount(4);
	await expect(segments.locator('option')).toHaveCount(3);
	await canvas.press('Escape'); await canvas.press('Delete');
	await draw([{ x: 120, y: 180 }, { x: 320, y: 180 }]);
	await properties.getByRole('button', { name: 'Convert to vector network', exact: true }).click();
	for (const [name, value] of [['Segment start handle X', '200'], ['Segment start handle Y', '200'], ['Segment end handle X', '-200'], ['Segment end handle Y', '200']]) { await field(name, value); }
	await properties.getByRole('button', { name: 'Add intersection nodes', exact: true }).click(); await expect(nodes.locator('option')).toHaveCount(4); await expect(segments.locator('option')).toHaveCount(4);
	await canvas.press('ControlOrMeta+z'); await expect(nodes.locator('option')).toHaveCount(2);
	await canvas.press('Escape'); await canvas.press('Delete');
	await draw([{ x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 300 }, { x: 100, y: 300 }, { x: 100, y: 100 }], true);
	await properties.getByRole('button', { name: 'Convert to vector network', exact: true }).click();
	const anchors = canvas.locator('.ash-sessions-design-path-handle[data-path-point="anchor"]');
	await anchors.nth(0).click(); await anchors.nth(2).click({ modifiers: ['Shift'] }); await properties.getByRole('button', { name: 'Connect selected nodes', exact: true }).click(); await expect(segments.locator('option')).toHaveCount(5);
	await anchors.nth(1).click(); await anchors.nth(3).click({ modifiers: ['Shift'] }); await properties.getByRole('button', { name: 'Connect selected nodes', exact: true }).click(); await expect(nodes.locator('option')).toHaveCount(5); await expect(segments.locator('option')).toHaveCount(8);
	await canvas.press('ControlOrMeta+z'); await expect(nodes.locator('option')).toHaveCount(4); await expect(segments.locator('option')).toHaveCount(5);
	await canvas.press('ControlOrMeta+z'); await expect(segments.locator('option')).toHaveCount(4);
	// A mirrored handle would bend each adjacent side back through its own endpoint.
	await anchors.nth(0).click();
	await anchors.nth(1).click({ modifiers: ['Shift'] });
	await properties.getByRole('combobox', { name: 'Handle mirroring', exact: true }).selectOption('none');
	await segments.selectOption('0');
	await field('Segment start handle Y', String(800 / 3)); await field('Segment end handle Y', String(800 / 3));
	await properties.getByRole('button', { name: 'Add intersection nodes', exact: true }).click(); await expect(nodes.locator('option')).toHaveCount(5); await expect(segments.locator('option')).toHaveCount(6);
	await canvas.press('ControlOrMeta+z'); await expect(nodes.locator('option')).toHaveCount(4);
	await field('Segment start handle Y', '400'); await field('Segment end handle Y', '400');
	await properties.getByRole('button', { name: 'Add intersection nodes', exact: true }).click(); await expect(nodes.locator('option')).toHaveCount(6); await expect(segments.locator('option')).toHaveCount(8);
	if (target.kind === 'browser') { await reopenOutlinedDesign(page, 'curve-intersections.ash'); await canvas.press('Tab'); await expect(nodes.locator('option')).toHaveCount(6); await expect(segments.locator('option')).toHaveCount(8); }
});

test('Sessions Design converts shaped variable-font text to editable outlines and restores text with undo', async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await openDesignWithProperties(page);
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = page.locator('[data-part="auxiliarybar"]');
	await canvas.press('t'); await canvas.locator('.ash-canvas-viewport').click({ position: { x: 160, y: 160 } }); await page.keyboard.press('Escape');
	const content = properties.getByRole('textbox', { name: 'Text content', exact: true }); await content.fill('office AV\nB8'); await content.press('Tab');
	const family = properties.getByRole('combobox', { name: 'Font family', exact: true }); await family.fill('Noto Sans'); await family.press('Tab');
	await properties.getByLabel('Font file for outlines', { exact: true }).setInputFiles('test/smoke/fixtures/design-fonts/NotoSans.ttf');
	await expect(properties.getByRole('status').filter({ hasText: 'Font loaded.' })).toBeVisible();
	const ink = await canvas.locator('[data-text-paragraph]').first().evaluate(element => {
		const span = element.querySelector('span')!, style = getComputedStyle(span), node = span.firstChild!;
		const range = document.createRange(); range.selectNodeContents(node); const rect = range.getBoundingClientRect();
		const context = document.createElement('canvas').getContext('2d')!; context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
		const metrics = context.measureText(node.textContent!); return { left: rect.left - metrics.actualBoundingBoxLeft, top: rect.top + metrics.fontBoundingBoxAscent - metrics.actualBoundingBoxAscent, width: metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight };
	});
	await canvas.press('Alt+Shift+f');
	await expect(canvas.locator('.ash-sessions-design-shapes > path[data-shape-id]')).toHaveCount(1);
	const outlineBox = await canvas.locator('.ash-sessions-design-shapes > path[data-shape-id]').boundingBox();
	expect(Math.abs(outlineBox!.x - ink.left)).toBeLessThan(1); expect(Math.abs(outlineBox!.y - ink.top)).toBeLessThan(1); expect(Math.abs(outlineBox!.width - ink.width)).toBeLessThan(1);
	await expect(canvas.locator('[data-artifact-canvas-text]')).toHaveCount(0);
	const path = canvas.locator('.ash-sessions-design-shapes > path[data-shape-id]');
	expect(await path.evaluate(element => (element as SVGPathElement).getTotalLength())).toBeGreaterThan(100);
	await expect(properties.getByRole('button', { name: 'Edit vector', exact: true })).toBeVisible();
	await canvas.press('ArrowRight'); await canvas.press('ControlOrMeta+z'); await canvas.press('ControlOrMeta+z');
	await expect(content).toHaveValue('office AV\nB8');
	await canvas.press('ControlOrMeta+Alt+o');
	const glyphs = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id] > path[data-shape-id]');
	await expect(glyphs).toHaveCount(8);
	expect(await glyphs.first().evaluate(element => (element as SVGPathElement).getBBox().width)).toBeLessThan(30); // ffi forms one glyph; spaces and line breaks have no outlines.
	await canvas.press('ControlOrMeta+z'); await expect(content).toHaveValue('office AV\nB8');
	await content.fill('q\u0301q\u0301'); await content.press('Tab');
	await canvas.press('ControlOrMeta+Alt+o'); await expect(glyphs).toHaveCount(4);
	const untracked = await glyphs.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().x));
	await canvas.press('ControlOrMeta+z');
	const tracking = properties.getByRole('spinbutton', { name: 'Letter spacing', exact: true }); await tracking.fill('20'); await tracking.press('Tab');
	await canvas.press('ControlOrMeta+Alt+o'); await expect(glyphs).toHaveCount(4);
	const tracked = await glyphs.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().x));
	// Tracking separates grapheme clusters, while each acute stays attached to its base glyph.
	expect(Math.abs((tracked[1] - tracked[0]) - (untracked[1] - untracked[0]))).toBeLessThan(.1);
	expect(Math.abs((tracked[3] - tracked[2]) - (untracked[3] - untracked[2]))).toBeLessThan(.1);
	expect(Math.abs((tracked[2] - tracked[0]) - (untracked[2] - untracked[0]) - 20)).toBeLessThan(.1);
	await canvas.press('ControlOrMeta+z'); await tracking.fill('0'); await tracking.press('Tab');
	await content.fill('Aa0'); await content.press('Tab'); await properties.locator('summary').filter({ hasText: /^Type details$/u }).click();
	const features = properties.getByRole('textbox', { name: 'OpenType features', exact: true }); await features.fill('aalt=1'); await features.press('Tab');
	await properties.getByRole('button', { name: 'Flatten selection', exact: true }).click(); await expect(path).toHaveCount(1); const firstAlternate = await path.getAttribute('d');
	await canvas.press('ControlOrMeta+z'); await features.fill('aalt=2'); await features.press('Tab'); await properties.getByRole('button', { name: 'Flatten selection', exact: true }).click();
	await expect(path).not.toHaveAttribute('d', firstAlternate!);
	await page.evaluate(() => document.fonts.clear());
	if (target.kind === 'browser') { const before = await path.getAttribute('d'); await reopenOutlinedDesign(page, 'alternate-outlines.ash'); await expect(path).toHaveAttribute('d', before!); }
	await page.screenshot({ path: testInfo.outputPath('design-text-outlines.png') });
});

async function reopenOutlinedDesign(page: Page, name: string, application?: PlaywrightApplication, filePath?: string): Promise<void> {
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true });
	if (application && 'windows' in application) {
		if (!filePath) throw new Error('Desktop persistence requires a test-owned path');
		// Replace the OS choice; save, reopen and document decoding still use the real host.
		await application.evaluate(({ dialog }, path) => {
			dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
			dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
		}, filePath);
	} else {
		await page.evaluate(async () => { const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(`ash-outline-${crypto.randomUUID()}`, { create: true }); Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: async () => folder }); });
	}
	await exportArtifactFormat(page, 'Ash source file (.ash)');
	if (!application || !('windows' in application)) {
		const dialog = page.getByRole('dialog', { name: 'Ash source file (.ash)', exact: true });
		await dialog.getByRole('textbox').fill(name);
		await dialog.getByRole('button', { name: 'OK', exact: true }).click();
	}
	await expect(canvas.locator('.ash-sessions-design-message')).toHaveText(`Saved ${name}`);
	const previousCanvas = await canvas.elementHandle();
	await clickCanvasBackgroundMenu(canvas, 'Open design');
	if (!application || !('windows' in application)) await page.locator('.ash-quick-pick-row-label').filter({ hasText: name }).click();
	await previousCanvas!.waitForElementState('hidden');
	// A newly imported document owns its own editor and properties pane.
	await expect(canvas.locator('.ash-canvas-surface')).toBeVisible();
	const toggle = page.locator('.ash-artifact-editor-header:visible').getByRole('button', { name: 'Show Canvas Properties', exact: true });
	if (await toggle.isVisible()) await toggle.click();
}

test('Sessions Design keeps rich outline colors, truncation and font failures atomic across save and reopen', async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await openDesignWithProperties(page);
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = page.locator('[data-part="auxiliarybar"]');
	await page.evaluate(() => Object.defineProperty(window, 'queryLocalFonts', { configurable: true, value: async () => { throw new DOMException('Denied', 'NotAllowedError'); } }));
	await canvas.press('t'); await canvas.locator('.ash-canvas-viewport').click({ position: { x: 160, y: 160 } }); await page.keyboard.press('Escape');
	const content = properties.getByRole('textbox', { name: 'Text content', exact: true }); await content.fill('AB'); await content.press('Tab');
	await properties.getByRole('button', { name: 'Flatten selection', exact: true }).click();
	await expect(properties.getByRole('status').filter({ hasText: 'Allow local font access' })).toBeVisible(); await expect(content).toHaveValue('AB');
	const family = properties.getByRole('combobox', { name: 'Font family', exact: true }); await family.fill('Noto Sans'); await family.press('Tab');
	await properties.getByLabel('Font file for outlines', { exact: true }).setInputFiles('test/smoke/fixtures/design-fonts/NotoSans.ttf');
	await expect(properties.getByRole('status').filter({ hasText: 'Font loaded.' })).toBeVisible();
	const weight = properties.getByRole('spinbutton', { name: 'Font weight', exact: true }); await weight.fill('650'); await weight.press('Tab');
	await canvas.press('Enter');
	await expect(canvas.getByRole('textbox', { name: 'Edit text', exact: true })).toBeFocused();
	await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('Shift+ArrowRight');
	await expect(properties.getByText('1 characters selected', { exact: true })).toBeVisible();
	const color = properties.getByRole('textbox', { name: 'Text color', exact: true }); await color.fill('#cc2200'); await color.press('Tab'); await canvas.press('Escape'); await canvas.press('Tab');
	await properties.getByRole('button', { name: 'Flatten selection', exact: true }).click();
	await expect(canvas.locator('.ash-sessions-design-shapes > g[data-shape-id] > path[fill="#cc2200"]')).toHaveCount(1);
	await expect(canvas.locator('.ash-sessions-design-shapes > g[data-shape-id] > path[fill="#808080"]')).toHaveCount(1);
	if (target.kind === 'browser') { await reopenOutlinedDesign(page, 'outlined-text.ash'); await expect(canvas.locator('.ash-sessions-design-shapes > g[data-shape-id] > path[fill="#cc2200"]')).toHaveCount(1); }
	await canvas.press('Escape'); await canvas.press('t'); await canvas.locator('.ash-canvas-viewport').click({ position: { x: 160, y: 260 } }); await page.keyboard.press('Escape');
	await content.fill('office office office office'); await content.press('Tab'); await family.fill('Noto Sans'); await family.press('Tab');
	await properties.getByRole('combobox', { name: 'Text resizing', exact: true }).selectOption('none');
	for (const [label, value] of [['Width', '120'], ['Height', '50']]) { const field = properties.getByRole('spinbutton', { name: label, exact: true }); await field.fill(value); await field.press('Tab'); }
	await properties.locator('summary').filter({ hasText: /^Type details$/u }).click();
	await properties.getByRole('checkbox', { name: 'Truncate text', exact: true }).check();
	await properties.getByRole('button', { name: 'Outline stroke', exact: true }).click();
	await new QuickAccess(page).runCommand('workbench.sessions.sidebar.designLayers');
	await expect(page.getByRole('treeitem', { name: '…', exact: true })).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('design-rich-text-outlines.png') });
});

test('Sessions Design stacks shadow and blur effects with cutouts, spread, undo and persistence', { tag: ['@browser-ui', '@browser-app-server', '@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await openDesignWithProperties(page);
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = page.locator('[data-part="auxiliarybar"]');
	const field = async (name: string, value: string): Promise<void> => {
		const input = properties.getByRole('spinbutton', { name, exact: true });
		await input.fill(value);
		await input.press('Tab');
	};
	const action = (name: string) => properties.getByRole('button', { name, exact: true }).click();
	const color = async (value: string): Promise<void> => {
		const input = properties.getByRole('textbox', { name: 'Shadow color', exact: true });
		await input.fill(value);
		await input.press('Tab');
	};
	await canvas.press('r'); await field('X', '160'); await field('Y', '160'); await field('Width', '200'); await field('Height', '140'); await paintColor(page, '#ffffff00');
	await action('Add effect'); await field('Effect blur', '0'); await field('Shadow X', '0'); await field('Shadow Y', '0'); await field('Shadow spread', '20'); await color('#ff0000ff');
	const layer = canvas.locator('.ash-sessions-design-shapes > [data-shape-id]').last();
	await expect(canvas.locator('.ash-canvas-surface')).toBeVisible();
	const box = await layer.boundingBox(); expect(box).toBeTruthy();
	const pixel = (x: number, y: number) => paintPixel(page, box!.x + x, box!.y + y);
	await expect.poll(async () => (await pixel(100, 70)).slice(0, 3).every(value => value >= 245)).toBe(true);
	await expect.poll(async () => (await pixel(-10, 70)).slice(0, 3)).toEqual([255, 0, 0]);
	await properties.getByRole('checkbox', { name: 'Show shadow behind transparent areas', exact: true }).check();
	await expect.poll(async () => (await pixel(100, 70)).slice(0, 3)).toEqual([255, 0, 0]);
	await action('Duplicate effect'); await color('#0000ffff');
	await expect.poll(async () => (await pixel(-10, 70)).slice(0, 3)).toEqual([0, 0, 255]);
	await action('Move effect down');
	await expect.poll(async () => (await pixel(-10, 70)).slice(0, 3)).toEqual([255, 0, 0]);
	await action('Remove effect'); await paintColor(page, '#ffffffff');
	await properties.getByRole('combobox', { name: 'Effect type', exact: true }).selectOption('inner-shadow');
	await field('Shadow spread', '12');
	await expect.poll(async () => (await pixel(8, 70)).slice(0, 3)).toEqual([255, 0, 0]);
	await expect.poll(async () => (await pixel(100, 70)).slice(0, 3)).toEqual([255, 255, 255]);
	await properties.getByRole('checkbox', { name: 'Effect visible', exact: true }).uncheck();
	await expect.poll(async () => (await pixel(8, 70)).slice(0, 3)).toEqual([255, 255, 255]);
	await canvas.press('ControlOrMeta+z');
	await expect(properties.getByRole('checkbox', { name: 'Effect visible', exact: true })).toBeChecked();
	await action('Add effect'); await properties.getByRole('combobox', { name: 'Effect type', exact: true }).selectOption('layer-blur'); await field('Effect blur', '16');
	await expect.poll(async () => { const value = await pixel(8, 70); return value[1] > 20 && value[1] < 180; }).toBe(true);
	await expect(properties.getByRole('button', { name: 'Duplicate effect', exact: true })).toBeDisabled();
	await action('Add effect'); await properties.getByRole('combobox', { name: 'Effect type', exact: true }).selectOption('background-blur');
	await action('Add effect');
	await expect(properties.getByRole('combobox', { name: 'Effect', exact: true }).locator('option')).toHaveCount(4);
	await reopenOutlinedDesign(page, 'Effects stack.ash', application, join(await realpath(testWorkspace.directory), 'Effects stack.ash'));
	await canvas.press('ControlOrMeta+a');
	await expect(properties.getByRole('combobox', { name: 'Effect', exact: true }).locator('option')).toHaveCount(4);
	await page.screenshot({ path: testInfo.outputPath('design-effects-stack.png') });
});

for (const type of ['layer-blur', 'background-blur'] as const) {
	test(`Sessions Design progressive ${type} interpolates pixels and preserves editing, persistence and export`, { tag: ['@browser-ui', '@browser-app-server', '@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
		const page = await workbench.openAgentsWindow(target.kind);
		await openDesignWithProperties(page);
		const canvas = page.getByRole('region', { name: 'Design canvas', exact: true });
		const properties = page.locator('[data-part="auxiliarybar"]');
		const field = async (name: string, value: string): Promise<void> => {
			const input = properties.getByRole('spinbutton', { name, exact: true });
			await input.fill(value); await input.press('Tab');
		};
		const add = async (width: number, color: string): Promise<void> => {
			await canvas.press('r');
			await field('X', '100'); await field('Y', '100');
			await field('Width', String(width)); await field('Height', '240');
			await paintColor(page, color);
		};
		await add(360, '#ffffff');
		await field('X', '40'); await field('Y', '40'); await field('Height', '360');
		await add(120, '#000000');
		if (type === 'background-blur') { await add(240, '#ffffff00'); }
		const name = properties.getByRole('textbox', { name: 'Layer name', exact: true });
		await name.fill('Progressive blur'); await name.press('Tab');
		await properties.getByRole('button', { name: 'Add effect', exact: true }).click();
		await properties.getByRole('combobox', { name: 'Effect type', exact: true }).selectOption(type);
		await properties.getByRole('combobox', { name: 'Blur mode', exact: true }).selectOption('progressive');
		await field('End blur', '24'); await field('Blur start Y (%)', '25'); await field('Blur end Y (%)', '75');
		const layer = canvas.locator('.ash-sessions-design-shapes > [data-shape-id]').last();
		await expect(canvas.locator('.ash-canvas-surface')).toBeVisible();
		let box = await layer.boundingBox(); expect(box).toBeTruthy();
		const pixel = (x: number, y: number) => paintPixel(page, box!.x + x, box!.y + y);
		await expect.poll(async () => (await pixel(112, 40))[0]).toBeLessThan(3);
		await expect.poll(async () => (await pixel(112, 200))[0]).toBeGreaterThan(50);
		const values: number[] = [];
		for (const y of [80, 100, 120, 140, 160]) { values.push((await pixel(112, y))[0]); }
		for (let index = 1; index < values.length; index++) { expect(values[index]).toBeGreaterThan(values[index - 1]); }
		const blurred = (await pixel(112, 200))[0];
		if (type === 'layer-blur') {
			await paintColor(page, '#00000080');
			for (const y of [80, 100, 120, 140, 160]) {
				const alpha = (await pixel(40, y))[0];
				expect(alpha).toBeGreaterThanOrEqual(126); expect(alpha).toBeLessThanOrEqual(130);
			}
			await paintColor(page, '#000000ff');
			await field('Rotation', '90');
			await expect.poll(async () => (await pixel(140, 172))[0]).toBeLessThan(3);
			await expect.poll(async () => Math.abs((await pixel(-20, 172))[0] - blurred)).toBeLessThanOrEqual(3);
			await field('Rotation', '0');
		}
		// Reversing both radii and endpoints leaves the field unchanged.
		await field('Start blur', '24'); await field('End blur', '0');
		await field('Blur start Y (%)', '75'); await field('Blur end Y (%)', '25');
		await expect.poll(async () => Math.abs((await pixel(112, 200))[0] - blurred)).toBeLessThanOrEqual(2);
		// A constant field must match uniform blur exactly.
		await field('End blur', '24');
		const equal = (await pixel(112, 120))[0];
		await properties.getByRole('combobox', { name: 'Blur mode', exact: true }).selectOption('uniform');
		await expect.poll(async () => Math.abs((await pixel(112, 120))[0] - equal)).toBeLessThanOrEqual(1);
		await canvas.press('ControlOrMeta+z');
		await field('Start blur', '0'); await field('Blur start Y (%)', '25'); await field('Blur end Y (%)', '75');
		await properties.getByRole('button', { name: 'Edit blur on canvas', exact: true }).click();
		const end = canvas.locator('[data-blur-handle="end"]');
		const endpoint = await end.boundingBox(); expect(endpoint).toBeTruthy();
		await page.mouse.move(endpoint!.x + endpoint!.width / 2, endpoint!.y + endpoint!.height / 2);
		await page.mouse.down(); await page.mouse.move(endpoint!.x + endpoint!.width / 2 + 24, endpoint!.y + endpoint!.height / 2 + 24); await page.mouse.up();
		await expect(properties.getByRole('spinbutton', { name: 'Blur end Y (%)', exact: true })).toHaveValue('85');
		await canvas.press('ControlOrMeta+z');
		await expect(properties.getByRole('spinbutton', { name: 'Blur end Y (%)', exact: true })).toHaveValue('75');
		await canvas.press('ArrowDown');
		await canvas.press('ControlOrMeta+z');
		await canvas.press('Escape'); await expect(end).toHaveCount(0);
		await field('Blur start X (%)', '-50'); await field('Blur end X (%)', '-50');
		await reopenOutlinedDesign(page, `Progressive ${type}.ash`, application, join(await realpath(testWorkspace.directory), `Progressive ${type}.ash`));
		await new QuickAccess(page).runCommand('workbench.sessions.sidebar.designLayers');
		await page.getByRole('tree', { name: 'Layers', exact: true }).getByText('Progressive blur', { exact: true }).click();
		await expect(properties.getByRole('combobox', { name: 'Blur mode', exact: true })).toHaveValue('progressive');
		await expect(properties.getByRole('spinbutton', { name: 'Blur start X (%)', exact: true })).toHaveValue('-50');
		// Reopening the Layers sidebar shifts the viewport origin.
		box = await layer.boundingBox(); expect(box).toBeTruthy();
		await expect.poll(async () => Math.abs((await pixel(112, 200))[0] - blurred)).toBeLessThanOrEqual(2);
		await page.screenshot({ path: testInfo.outputPath(`progressive-${type}.png`) });
		if (type === 'background-blur') {
			await canvas.press('ControlOrMeta+d'); await field('X', '100'); await field('Y', '100');
			await expect.poll(async () => Math.abs((await pixel(112, 200))[0] - blurred)).toBeLessThanOrEqual(2);
		}
		const exportPath = join(await realpath(testWorkspace.directory), 'progressive.svg');
		if ('windows' in application) await application.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, exportPath);
		await exportArtifactFormat(page, 'SVG');
		if (!('windows' in application)) {
			const exportDialog = page.getByRole('dialog', { name: 'Export SVG', exact: true });
			await exportDialog.getByRole('textbox').fill('progressive.svg');
			await exportDialog.getByRole('button', { name: 'OK', exact: true }).click();
		}
		await expect(canvas.locator('.ash-sessions-design-message')).toHaveText('Exported progressive.svg');
		const svg = target.appServerMode === 'required' ? await readFile(exportPath, 'utf8') : await page.evaluate(async () => {
			const folder = await (window as unknown as { showDirectoryPicker(): Promise<FileSystemDirectoryHandle>; }).showDirectoryPicker();
			return (await (await folder.getFileHandle('progressive.svg')).getFile()).text();
		});

		await page.locator('.ash-artifact-editor-header:visible').getByRole('button', { name: 'Hide Canvas Properties', exact: true }).click();
		await canvas.getByRole('button', { name: 'Code', exact: true }).click();
		const code = await canvas.getByRole('textbox', { name: 'Generated code', exact: true }).inputValue();
		let preview: Page;
		if ('windows' in application) {
			const opened = application.waitForEvent('window');
			await application.evaluate(async ({ BrowserWindow }) => {
				const window = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
				await window.loadURL('about:blank');
			});
			preview = await opened;
		} else {
			preview = await page.context().newPage();
		}
		try {
			await preview.setContent(code);
			const exported = await preview.locator('[data-design-kind="rectangle"]').last().boundingBox(); expect(exported).toBeTruthy();
			await expect.poll(async () => Math.abs((await paintPixel(preview, exported!.x + 112, exported!.y + 200))[0] - blurred)).toBeLessThanOrEqual(2);
			await preview.screenshot({ path: testInfo.outputPath(`progressive-${type}-export.png`) });
			const svgBounds = await preview.evaluate(async content => {
				const root = new DOMParser().parseFromString(content, 'image/svg+xml').documentElement;
				const bounds = root.getAttribute('viewBox')!.split(' ').map(Number);
				const image = new Image();
				image.src = `data:image/svg+xml,${encodeURIComponent(content)}`;
				document.body.replaceChildren(image);
				await image.decode();
				return bounds;
			}, svg);
			const imageBox = await preview.locator('img').boundingBox(); expect(imageBox).toBeTruthy();
			await expect.poll(async () => Math.abs((await paintPixel(preview, imageBox!.x + 212 - svgBounds[0], imageBox!.y + 300 - svgBounds[1]))[0] - blurred)).toBeLessThanOrEqual(2);
			await preview.screenshot({ path: testInfo.outputPath(`progressive-${type}-svg.png`) });
		} finally { await preview.close(); }
	});
}


const restartTest = test.extend({ electronUserSettings: { 'window.reuseAgentWindow': false } });

restartTest('Sessions Slides autosaves a saved artifact and exports an independent copy', { tag: ['@electron-app-server'] }, async ({ target, workbench, application, testWorkspace }) => {
	if (!('windows' in application)) throw new Error('Expected Electron application');
	const workspaceRoot = await realpath(testWorkspace.directory);
	const path = join(workspaceRoot, 'slides.ash');
	const profile = await application.evaluate(() => process.env.ASH_HOME!);
	const id = await writeCanvasFixture(profile, CanvasWorkspaceId.Slides);
	const original = await application.evaluateHandle(({ dialog }) => dialog.showSaveDialog);
	try {
		await application.evaluate(({ dialog }, path) => {
			dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
		}, path);
		let page = await workbench.openAgentsWindow(target.kind);
		const openArtifacts = (page: Page) => page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
		const openDeck = async () => {
			await openArtifacts(page);
			await page.locator(`[data-artifact-workspace="canvas:${id}"]`).press('Enter');
		};
		await openDeck();
		const workspace = page.locator('[data-artifact-mode="slides"]:visible');
		const heading = page.locator('.ash-artifact-editor-header:visible');
		const artifactTitle = heading.getByRole('button', { name: 'Artifact menu' });
		await expect(page.getByRole('tab', { name: 'Studio launch', selected: true })).toBeVisible();
		await artifactTitle.click();
		await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
		const rename = heading.getByRole('textbox', { name: 'Rename artifact', exact: true });
		await expect(rename).toBeFocused();
		await rename.press('Escape');
		await expect(artifactTitle).toBeFocused();
		await artifactTitle.press('Enter');
		const actions = page.getByRole('menu').getByRole('menuitem');
		await expect(actions).toHaveText(['Version history', 'Handoff to Ash Code', 'Open in new window', 'Pin to sidebar', 'Rename', 'Delete…']);
		await page.keyboard.press('Escape');
		await expect(heading.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
		const link = artifactLink(workspaceRoot, 'canvas', id);
		const codePage = await workbench.openAgentsWindow(target.kind, 'code');
		const draft = codePage.locator('.ash-sessions-chat-slot.active:visible .ash-chat');
		await expect(draft).toHaveAttribute('data-untitled-session-id', /.+/u);
		const draftId = (await draft.getAttribute('data-untitled-session-id'))!;
		await new Editor(draft).waitForTypeInEditor('Existing unsent Code draft');
		await new Workbench(page).switchAgentWindowMode('chat');
		await openDeck();
		await artifactTitle.press('Enter');
		await actions.getByText('Handoff to Ash Code', { exact: true }).click();
		await expect(draft.getByText('Studio launch.ash.json', { exact: true })).toBeVisible();
		await expect(draft).not.toHaveAttribute('data-untitled-session-id', draftId);
		await codePage.locator('[data-action-id="sessions.search"] button').click();
		await codePage.getByRole('dialog', { name: 'Search', exact: true }).locator(`[role="option"][data-list-id="draft:${draftId}"]`).click();
		await new Editor(draft).waitForEditorContents(text => text === 'Existing unsent Code draft');
		await new Workbench(page).switchAgentWindowMode('chat');
		await openDeck();
		const slidePages = (window: Page) => window.locator('[data-artifact-mode="slides"]:visible').locator('.ash-slide-thumbnail:visible, .ash-index-rail-marks:visible > span');
		const pages = slidePages(page);
		await expect(pages).toHaveCount(2);
		const opening = application.waitForEvent('window');
		await artifactTitle.click();
		await page.getByRole('menuitem', { name: 'Open in new window', exact: true }).click();
		const popup = await opening;
		await expect(popup.getByRole('heading', { name: 'Studio launch' })).toBeVisible();
		await popup.getByRole('button', { name: 'Return to main window' }).click();
		await expect(pages).toHaveCount(2);
		const section = await openArtifactExport(page);
		await expect(section.locator('option')).toHaveText(['PPTX', 'PDF', 'PNG', 'Ash source file (.ash)']);
		await exportArtifactFormat(page, 'Ash source file (.ash)');
		await expect(workspace.locator('.ash-sessions-design-message')).toHaveText('Saved slides.ash');
		await page.getByRole('button', { name: 'Hide Canvas Properties' }).click();
		const exported = () => readSavedCanvas(path);
		const snapshot = await exported();
		expect(snapshot.documentId).toBe(id);
		expect(snapshot.shapes).toHaveLength(2);

		await heading.getByRole('button', { name: 'Add slide', exact: true }).click();
		await expect(pages).toHaveCount(3);
		const prior = await application.browserWindow(page);
		const closed = page.waitForEvent('close');
		await prior.evaluate(window => window.close());
		await closed;
		const otherFolder = join(workspaceRoot, 'another workspace');
		await mkdir(otherFolder);
		const openingOther = application.waitForEvent('window');
		await application.evaluate(({ app }, folder) => {
			app.emit('second-instance', {}, [], process.cwd(), { launchArguments: ['--agents-window', '--folder', folder] });
		}, otherFolder);
		const otherWindow = await openingOther;
		await otherWindow.getByRole('button', { name: 'Trust and Open', exact: true }).click();
		await otherWindow.locator('.ash-sessions-activity-content').getByRole('button', { name: 'New Chat', exact: true }).click();
		await otherWindow.locator('[data-part="sessions"] .stanza-editor-input:visible').focus();
		await otherWindow.keyboard.insertText(link);
		const switching = application.waitForEvent('window');
		await otherWindow.locator('[data-part="sessions"] .stanza-editor').getByText('ash://artifact/open/', { exact: false })
			.click({ modifiers: ['ControlOrMeta'], position: { x: 12, y: 8 } });
		page = await switching;
		const reopenedPages = slidePages(page);
		await expect(reopenedPages).toHaveCount(3);
		await expect(page.getByText('The Agents Window already has an unsent draft in this chat.', { exact: false })).toHaveCount(0);
		await page.getByRole('button', { name: 'Toggle Side Panel', exact: true, pressed: true }).click();
		const chatInput = page.locator('[data-part="sessions"] .stanza-editor-input:visible');
		await chatInput.focus();
		await page.keyboard.insertText('Keep this unsent draft while opening the artifact.');
		await openBesideChat(application, link);
		await expect(reopenedPages).toHaveCount(3);
		await page.getByRole('button', { name: 'Toggle Side Panel', exact: true, pressed: true }).click();
		await expect(page.locator('[data-part="sessions"] .stanza-editor:visible'))
			.toContainText('Keep this unsent draft while opening the artifact.');
		await openArtifacts(page);
		await page.locator('.ash-artifacts-sort').click();
		await page.getByRole('menuitem', { name: 'Owner', exact: true }).press('ArrowRight');
		await page.getByRole('menuitemradio', { name: 'You', exact: true }).click();
		const card = page.locator('.ash-artifacts-card.slides[data-artifact-workspace]').filter({ hasText: 'Studio launch' });
		await expect(card).toHaveCount(1);
		// The archive preserves the snapshot identity. Import creates a new, writable copy.
		await expect(card).toHaveAttribute('data-artifact-workspace', `canvas:${id}`);
		await card.press('Enter');
		await expect(slidePages(page)).toHaveCount(3);
		expect(await exported()).toEqual(snapshot);
		const openDialog = await application.evaluateHandle(({ dialog }) => dialog.showOpenDialog);
		try {
			await application.evaluate(({ dialog }, path) => {
				dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
			}, path);
			await page.locator('.ash-editor-tab-strip:visible').getByRole('button', { name: 'Add Tab', exact: true }).click();
			await page.getByRole('menuitem', { name: 'Import Ash file…', exact: true }).click();
			await expect(slidePages(page)).toHaveCount(2);
		} finally {
			await application.evaluate(({ dialog }, saved) => { dialog.showOpenDialog = saved; }, openDialog);
			await openDialog.dispose();
		}
		const slidesRoot = join(artifactFilesRoot(URI.file(profile)).fsPath, 'slides');
		const copies = (await readdir(slidesRoot)).filter(entry => entry !== id && !entry.startsWith('.'));
		expect(copies).toHaveLength(1);
		const copy = await readSavedCanvas(join(slidesRoot, copies[0], 'manifest.json'));
		expect(copy.documentId).toBe(copies[0]);
		expect(copy.documentId).not.toBe(snapshot.documentId);
		expect(copy.artifactId).not.toBe(snapshot.artifactId);
		expect(copy.shapes.map(shape => shape.id)).toEqual(snapshot.shapes.map(shape => shape.id));
		expect((await readSavedCanvas(join(slidesRoot, id, 'manifest.json'))).shapes).toHaveLength(3);
	} finally {
		await application.evaluate(({ dialog }, saved) => { dialog.showSaveDialog = saved; }, original);
		await original.dispose();
	}
});

test('Sessions Design automatically retains an untitled draft across window reopen without save confirmation', async ({ target, workbench, application }, testInfo) => {
	let page = await workbench.openAgentsWindow(target.kind);
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	let canvas = page.getByRole('region', { name: 'Design canvas', exact: true });
	await expect(page.locator('[data-part="titlebar"]').getByRole('tab', { selected: true })).toHaveText('Untitled design');
	await expect(page.locator('[data-artifact-mode="design"] .ash-artifacts-workspace-navigation')).toHaveCount(0);
	// The canvas fills the editor body below the tabs and title bar.
	await expect.poll(async () => {
		const editor = await page.locator('.ash-artifacts:visible').boundingBox();
		const canvasBounds = await canvas.locator('.ash-canvas-viewport').boundingBox();
		return Math.max(Math.abs(canvasBounds!.y - editor!.y), Math.abs(canvasBounds!.y + canvasBounds!.height - editor!.y - editor!.height));
	}).toBeLessThanOrEqual(2);
	await canvas.press('r');
	const shape = canvas.locator('.ash-sessions-design-shapes > rect[data-shape-id]');
	await expect(shape).toHaveCount(1);
	const id = await shape.getAttribute('data-shape-id');
	await expect(canvas).not.toHaveClass(/\bdirty\b/u);
	await canvas.press('ControlOrMeta+s');
	await expect(page.getByRole('dialog')).toHaveCount(0);
	const menu = await inspectCanvasMenu(canvas, true);
	expect(menu.some(item => /^(Save a copy|Export)/u.test(item.label))).toBe(false);
	await page.screenshot({ path: testInfo.outputPath('design-autosaved-draft.png') });
	page = await workbench.reopenAgentsWindow(application, page);
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	canvas = page.getByRole('region', { name: 'Design canvas', exact: true });
	await expect(canvas.locator('.ash-sessions-design-shapes > rect[data-shape-id]')).toHaveAttribute('data-shape-id', id!);
	await expect(canvas).not.toHaveClass(/\bdirty\b/u);
	await canvas.press('Tab'); await canvas.press('ArrowRight');
	const movedX = await canvas.locator('.ash-sessions-design-shapes > rect[data-shape-id]').getAttribute('x');
	if (target.kind === 'browser') { await expect(canvas).not.toHaveClass(/\bdirty\b/u); }
	page = await workbench.reopenAgentsWindow(application, page);
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	canvas = page.getByRole('region', { name: 'Design canvas', exact: true });
	await expect(canvas.locator('.ash-sessions-design-shapes > rect[data-shape-id]')).toHaveAttribute('x', movedX!);
	await expect(page.getByRole('dialog')).toHaveCount(0);
	if ('windows' in application) {
		const profile = await application.evaluate(() => process.env.ASH_HOME!);
		const drafts = join(profile, 'Artifacts');
		const manifests = (await readdir(drafts, { recursive: true })).filter(path => path.endsWith('manifest.json'));
		expect(manifests).toHaveLength(1);
		const saved = await readSavedCanvas(join(drafts, manifests[0]));
		expect(saved.shapes.find(shape => shape.id === id)?.x).toBe(Number(movedX));
	}
	await page.screenshot({ path: testInfo.outputPath('design-restored-after-close.png') });
});

test('Sessions Design color widgets edit page backgrounds and fills and restore them after closing', async ({ application, target, workbench }, testInfo) => {
	let page = await workbench.openAgentsWindow(target.kind);
	await openDesignWithProperties(page);
	let properties = page.locator('[data-part="auxiliarybar"]');
	let canvas = page.getByRole('region', { name: 'Design canvas', exact: true });
	await expect(properties.locator('.ash-design-page-name, .ash-design-page-summary')).toHaveCount(0);
	const background = properties.getByRole('textbox', { name: 'Page background color', exact: true });
	await background.fill('E8EEF6'); await background.press('Enter');
	await expect(canvas.locator('.ash-canvas-viewport')).toHaveCSS('background-color', 'rgb(232, 238, 246)');
	await canvas.press('ControlOrMeta+z');
	await expect(background).toHaveValue('FFFFFF');
	await canvas.press('ControlOrMeta+Shift+z');
	await expect(background).toHaveValue('E8EEF6');
	await properties.getByRole('button', { name: 'Page background', exact: true }).click();
	await expect(page.getByRole('dialog', { name: /^Color picker/u })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(properties.getByRole('button', { name: 'Page background', exact: true })).toBeFocused();
	await page.screenshot({ path: testInfo.outputPath('page-background-widget.png') });
	await canvas.press('r');
	const color = properties.getByRole('textbox', { name: 'Fill color', exact: true });
	await color.fill('invalid'); await color.press('Enter');
	await expect(color).toHaveAttribute('aria-invalid', 'true');
	await color.fill('2F6FED'); await color.press('Enter');
	const opacity = properties.getByRole('spinbutton', { name: 'Fill opacity (%)', exact: true });
	await opacity.fill('40'); await opacity.press('Enter');
	await expect(canvas.locator('rect[data-shape-id]')).toHaveAttribute('fill', '#2f6fed66');
	const widget = color.locator('..');
	await widget.scrollIntoViewIfNeeded();
	await expect.poll(() => widget.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
	await page.screenshot({ path: testInfo.outputPath('fill-color-widget.png') });
	if (target.kind === 'browser') { await expect(canvas).not.toHaveClass(/\bdirty\b/u); }
	page = await workbench.reopenAgentsWindow(application, page);
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	canvas = page.getByRole('region', { name: 'Design canvas', exact: true });
	properties = page.locator('[data-part="auxiliarybar"]');
	await expect(properties.getByRole('textbox', { name: 'Page background color', exact: true })).toHaveValue('E8EEF6');
	await expect(canvas.locator('rect[data-shape-id]')).toHaveAttribute('fill', '#2f6fed66');
	await expect(canvas.locator('.ash-canvas-viewport')).toHaveCSS('background-color', 'rgb(232, 238, 246)');
});
