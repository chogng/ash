import { access, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { Locator } from '@playwright/test';
import type { BaseWindow, OpenDialogOptions } from 'electron';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { DEVELOPMENT_DIR_PERMISSIONS, RESTRICTED_DIR_PERMISSIONS } from '../../../../src/ash/platform/workspace/common/workspaceTrust.js';
import { connectProfile, enableFixtureModel } from './sessionProfileFixture.js';
import { expect, test } from '../../../automation/test.js';
import { Editor } from '../../../automation/editor.js';
import { Menus } from '../../../automation/menus.js';
import { QuickAccess } from '../../../automation/quickaccess.js';

test('Ash projects store opaque conversation memberships without creating sessions', { tag: ['@electron-app-server'] }, async ({ application, testWorkspace, workbench }) => {
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = connection;
		const projectId = randomUUID();
		const { project } = await client.request(APP_SERVER_METHODS['project/create'], {
			commandId: randomUUID(), projectId, name: 'Conversation membership fixture', description: '', materials: [], scope: 'chat',
		});
		const conversationId = randomUUID();
		const { project: linked } = await client.request(APP_SERVER_METHODS['project/conversation/membership'], {
			commandId: randomUUID(), projectId, expectedRevision: project.revision, conversationId, membership: 'link',
		});
		const { project: saved } = await client.request(APP_SERVER_METHODS['project/read'], { projectId });
		expect(saved.externalConversationIds).toEqual([conversationId]);
		expect(saved.sessionIds).toEqual([]);
		const { project: unlinked } = await client.request(APP_SERVER_METHODS['project/conversation/membership'], {
			commandId: randomUUID(), projectId, expectedRevision: linked.revision, conversationId, membership: 'unlink',
		});
		expect(unlinked.externalConversationIds ?? []).toEqual([]);
	} finally {
		await connection.close();
	}
});

test('sidebar project menus share actions and retain appearance across window reopen', { tag: ['@electron-app-server'] }, async ({ application, target, testWorkspace, workbench }) => {
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = connection;
		const create = async (name: string, scope: 'chat' | 'code') => (await client.request(APP_SERVER_METHODS['project/create'], {
			commandId: randomUUID(), projectId: randomUUID(), name, description: '', materials: [], scope,
		})).project;
		const chat = await create('Chat appearance fixture', 'chat');
		const code = await create('Code appearance fixture', 'code');
		const read = async (projectId: string) => (await client.request(APP_SERVER_METHODS['project/read'], { projectId })).project;
		let page = await workbench.openAgentsWindow(target.kind);
		const header = (name: string) => page.getByRole('button', { name, exact: true });
		const expectChatProjectMenu = () => expect(page.getByRole('menuitem')).toHaveText(['Pin', 'Project settings', 'Project memory', 'Archive', 'Delete']);
		const expectCodeProjectMenu = () => expect(page.getByRole('menuitem')).toHaveText(['New conversation in this project', 'Pin', 'Edit', 'Manage Bots', 'Remove project']);
		const projectRow = (id: string) => page.locator(`.ash-sessions-list:visible [data-project-id="${id}"]`);
		const more = (id: string) => projectRow(id).getByRole('button', { name: 'More project actions', exact: true });
		const setPinned = async (id: string, name: string, pinned: boolean) => {
			await header(name).press('Shift+F10');
			await page.getByRole('menuitem', { name: pinned ? 'Pin' : 'Unpin', exact: true }).click();
			await expect(projectRow(id)).toHaveAttribute('data-parent-section', pinned ? 'pinned' : 'projects');
			await expect(header(name)).toBeFocused();
		};
		const setAppearance = async (dialog: Locator, icon: string, color?: string) => {
			const appearance = 'Change project appearance';
			await dialog.getByRole('button', { name: appearance, exact: true }).click();
			const picker = page.getByRole('dialog', { name: appearance, exact: true });
			await picker.getByRole('combobox', { name: 'Search icons' }).fill(icon);
			await picker.getByRole('option', { name: icon, exact: true }).click();
			if (color) await picker.getByRole('button', { name: color, exact: true }).click();
			await picker.getByRole('button', { name: 'Done', exact: true }).click();
		};
		const chatSettings = () => page.getByRole('dialog', { name: 'Project settings', exact: true });
		const save = async (dialog: Locator) => {
			await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
			await expect(dialog).toHaveCount(0);
		};
		const expectChatColor = () => expect(header(chat.name).locator('.ash-sessions-list-project-icon')).toHaveAttribute('style', /color: var\(--ash-terminal-ansiRed\)/);

		await header(chat.name).click({ button: 'right' });
		await expectChatProjectMenu();
		await page.keyboard.press('Escape');
		await header(chat.name).hover();
		await more(chat.projectId).click();
		await expectChatProjectMenu();
		await page.getByRole('menuitem', { name: 'Project settings', exact: true }).click();
		await setAppearance(chatSettings(), 'chat', 'Red');
		await save(chatSettings());
		await expect(header(chat.name).locator('[data-ash-icon-id="chat"]')).toHaveCount(1);
		await expect.poll(async () => (await read(chat.projectId)).color).toBe('terminal.ansiRed');
		await expectChatColor();
		await setPinned(chat.projectId, chat.name, true);

		page = await workbench.reopenAgentsWindow(application, page);
		await expect(projectRow(chat.projectId)).toHaveAttribute('data-parent-section', 'pinned');
		await setPinned(chat.projectId, chat.name, false);
		await expect(header(chat.name).locator('[data-ash-icon-id="chat"]')).toHaveCount(1);
		await expectChatColor();
		await header(chat.name).press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Project settings', exact: true }).press('Enter');
		await setAppearance(chatSettings(), 'projects');
		await save(chatSettings());
		await expect.poll(async () => (await read(chat.projectId)).icon).toBeUndefined();
		await expect(header(chat.name).locator('[data-ash-icon-id="projects"]')).toHaveCount(1);
		expect((await read(chat.projectId)).color).toBe('terminal.ansiRed');

		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await expect(header(code.name)).toBeVisible();
		await expect(header(code.name)).not.toHaveAttribute('aria-expanded');
		await header(code.name).click();
		await expect(page.getByRole('menu')).toHaveCount(0);
		await header(code.name).click({ button: 'right' });
		await expectCodeProjectMenu();
		await page.keyboard.press('Escape');
		await header(code.name).press('Tab');
		await expect(more(code.projectId)).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(projectRow(code.projectId).getByRole('button', { name: 'New conversation in this project', exact: true })).toBeFocused();
		await more(code.projectId).press('Enter');
		await expectCodeProjectMenu();
		await page.getByRole('menuitem', { name: 'Edit', exact: true }).press('Enter');
		const edit = page.getByRole('dialog', { name: 'Edit', exact: true });
		const name = edit.getByRole('textbox', { name: 'What are you working on?', exact: true });
		await expect(name).toHaveValue(code.name);
		await setAppearance(edit, 'chat');
		await name.fill('Renamed Code project');
		await save(edit);
		const renamed = header('Renamed Code project');
		await expect(renamed).toBeVisible();
		await expect(renamed.locator('[data-ash-icon-id="chat"]')).toHaveCount(1);
		expect((await read(code.projectId)).icon).toBe('chat');
		const createSession = async (title: string) => (await client.request(APP_SERVER_METHODS['session/create'], {
			commandId: randomUUID(), kind: 'code', title, agent: { type: 'default' }, executionTarget: { type: 'local', root: testWorkspace.directory },
		})).session.sessionId;
		const members = [await createSession('First project conversation'), await createSession('Second project conversation')];
		const outside = await createSession('Unrelated conversation');
		for (const sessionId of members) {
			const project = await read(code.projectId);
			await client.request(APP_SERVER_METHODS['project/session/link'], {
				commandId: randomUUID(), projectId: project.projectId, expectedRevision: project.revision, sessionId,
			});
		}
		await setPinned(code.projectId, 'Renamed Code project', true);
		for (const sessionId of members) {
			await expect(page.locator(`[data-item="session:${sessionId}"][data-parent-project-id="${code.projectId}"]`)).toHaveAttribute('data-parent-section', 'pinned');
		}
		await setPinned(code.projectId, 'Renamed Code project', false);
		for (const sessionId of members) {
			const row = page.locator(`[data-item="session:${sessionId}"][data-parent-project-id="${code.projectId}"]`);
			await row.locator('button.ash-sessions-list-item').press('Shift+F10');
			await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
			await expect(page.locator(`[data-item="session:${sessionId}"][data-parent-section="pinned"]`)).toBeVisible();
		}
		await expect(renamed).not.toHaveAttribute('aria-expanded');
		await renamed.click();
		await expect(page.getByRole('menu')).toHaveCount(0);
		await renamed.press('Enter');
		await expect(page.getByRole('menu')).toHaveCount(0);
		await renamed.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Remove project', exact: true }).press('Enter');
		const confirmation = page.getByRole('dialog').filter({ hasText: 'Remove project "Renamed Code project"?' });
		await expect(confirmation).toContainText('The project will be permanently removed. Its conversations will be archived.');
		await confirmation.getByRole('button', { name: 'Remove', exact: true }).click();
		await expect(renamed).toHaveCount(0);
		await expect(read(code.projectId)).rejects.toThrow('ProjectNotFound');
		const { sessions } = await client.request(APP_SERVER_METHODS['session/list'], {});
		expect(members.map(id => sessions.find(session => session.sessionId === id)?.status)).toEqual(['archived', 'archived']);
		expect(sessions.find(session => session.sessionId === outside)?.status).toBe('active');
	} finally {
		await connection.close();
	}
});

test('switching modes separates conversations, projects and Activity Bar entries', { tag: ['@electron-app-server'] }, async ({ application, target, testWorkspace, workbench }) => {
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = connection;
		const createProject = async (name: string, scope: 'chat' | 'code') => (await client.request(APP_SERVER_METHODS['project/create'], {
			commandId: randomUUID(), projectId: randomUUID(), name, description: '', materials: [], scope,
		})).project;
		const first = await createProject('First Chat project', 'chat');
		const second = await createProject('Second Chat project', 'chat');
		const codeWorkspace = await createProject('Code project', 'code');
		const title = 'Organize this conversation';
		const { session: chatSession } = await client.request(APP_SERVER_METHODS['session/create'], {
			commandId: randomUUID(), kind: 'chat', title: 'Organize this chat', agent: { type: 'default' }, executionTarget: null,
		});
		const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
			commandId: randomUUID(), kind: 'code', title, agent: { type: 'default' }, executionTarget: { type: 'local', root: testWorkspace.directory },
		});
		const { session: previous } = await client.request(APP_SERVER_METHODS['session/create'], {
			commandId: randomUUID(), kind: 'code', title: 'Previous workspace conversation', agent: { type: 'default' },
			executionTarget: { type: 'local', root: testWorkspace.directory },
		});
		await client.request(APP_SERVER_METHODS['project/session/link'], {
			commandId: randomUUID(), projectId: codeWorkspace.projectId, expectedRevision: codeWorkspace.revision, sessionId: session.sessionId,
		});
		const members = async (projectId: string) => (await client.request(APP_SERVER_METHODS['project/read'], { projectId })).project.sessionIds;
		const page = await workbench.openAgentsWindow(target.kind);
		const activity = page.getByRole('toolbar', { name: /^Navigation\b/ });
		const mode = page.locator('.ash-window-mode-control');
		const menus = new Menus(page);
		const listActions = page.locator('[data-part="sidebar"] .ash-sessions-list:visible')
			.getByRole('toolbar', { name: 'Sessions List Actions', exact: true });
		const createProjectAction = listActions.getByRole('button', { name: 'Create project', exact: true });
		const moreSessionsActions = listActions.getByRole('button', { name: 'More Sessions Actions', exact: true });
		const grouping = async (selected: string, next: string) => {
			await moreSessionsActions.press('Enter');
			await page.getByRole('menuitem', { name: `Group By ${selected}`, exact: true }).press('ArrowRight');
			await expect(page.getByRole('menuitemradio', { name: selected, exact: true, checked: true })).toBeVisible();
			await page.getByRole('menuitemradio', { name: next, exact: true }).press('Enter');
			await expect(moreSessionsActions).toBeFocused();
		};
		const newMenu = () => menus.inspect(application, () => activity.locator('[data-action-id="sessions.newSession"]').getByRole('button').click({ button: 'right' }));
		const expectConversationMenu = async (mode: 'chat' | 'code', pin = 'Pin') => {
			for (const name of [pin, 'Rename', 'Add to project', 'Move to group', 'Move to project', 'Remove from project', 'Archive', 'Delete']) {
				await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
			}
			await expect(page.getByRole('menuitem', { name: 'Compare Agents…', exact: true })).toHaveCount(mode === 'code' ? 1 : 0);
			await expect(page.getByRole('menuitem', { name: 'Show Conversation Recap', exact: true })).toHaveCount(mode === 'code' ? 1 : 0);
			await expect(page.getByRole('menuitem', { name: 'Open in new window', exact: true })).toHaveCount(mode === 'code' ? 1 : 0);
			if (mode === 'code') {
				await expect(page.getByRole('menuitem', { name: 'Continue in Code', exact: true })).toHaveCount(0);
				await expect(page.getByRole('menuitem', { name: 'Share', exact: true })).toHaveCount(0);
			}
		};
		await expect(activity.locator('[data-action-id="sessions.open.projects"]')).toBeVisible();
		await expect(activity.locator('[data-action-id="sessions.open.artifacts"]')).toBeVisible();
		expect((await newMenu()).some(item => item.label.startsWith('ChatGPT'))).toBe(true);
		const chat = page.locator('.ash-chat-navigation-list');
		const projects = chat.locator('[data-section="projects"]');
		await projects.hover();
		await expect(listActions).toHaveCSS('opacity', '1');
		await expect(createProjectAction).toBeVisible();
		await expect(moreSessionsActions).toBeVisible();
		const row = chat.getByRole('button', { name: chatSession.title, exact: true });
		const firstProject = chat.getByRole('button', { name: first.name, exact: true });
		const secondProject = chat.getByRole('button', { name: second.name, exact: true });
		await expect(firstProject).toBeVisible();
		await expect(chat.locator('[data-parent-section="recent"]').getByRole('button', { name: chatSession.title, exact: true })).toBeVisible();
		await expect(chat.getByText('No Project', { exact: true })).toHaveCount(0);
		await firstProject.press('ArrowRight');
		await expect(firstProject).not.toHaveAttribute('aria-expanded');
		await expect(chat.getByText('No chats in this project', { exact: true })).toHaveCount(0);
		await expect(chat.getByRole('button', { name: codeWorkspace.name, exact: true })).toHaveCount(0);
		await expect(chat.getByRole('button', { name: title, exact: true })).toHaveCount(0);
		await row.dragTo(firstProject);
		await expect.poll(() => members(first.projectId)).toEqual([chatSession.sessionId]);
		const projectRow = chat.locator(`[data-parent-project="project:${first.projectId}"]`)
			.getByRole('button', { name: chatSession.title, exact: true });
		await firstProject.press('ArrowRight');
		await expect(firstProject).toHaveAttribute('aria-expanded', 'true');
		await firstProject.press('ArrowLeft');
		await expect(firstProject).toHaveAttribute('aria-expanded', 'false');
		await expect(projectRow).toBeHidden();
		await firstProject.press('ArrowRight');
		await expect(projectRow).toBeVisible();
		await projectRow.click({ button: 'right' });
		await expectConversationMenu('chat');
		await page.keyboard.press('Escape');
		await projectRow.press('Shift+F10');
		await expectConversationMenu('chat');
		await page.keyboard.press('Escape');
		await expect(projectRow).toBeFocused();
		await projectRow.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
		await expect(chat.locator('[data-parent-section="pinned"]').getByRole('button', { name: chatSession.title, exact: true })).toBeVisible();
		await projectRow.press('Shift+F10');
		await expectConversationMenu('chat', 'Unpin');
		await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click();
		await expect(chat.locator('[data-parent-section="pinned"]').getByRole('button', { name: chatSession.title, exact: true })).toHaveCount(0);
		await projectRow.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Move to project', exact: true }).press('ArrowRight');
		const destinations = page.getByRole('menu', { name: 'Move to project', exact: true });
		await expect(destinations.getByRole('menuitem', { name: first.name, exact: true })).toHaveCount(0);
		await destinations.getByRole('menuitem', { name: second.name, exact: true }).click();
		await expect.poll(() => members(second.projectId)).toEqual([chatSession.sessionId]);
		await expect.poll(() => members(first.projectId)).toEqual([]);
		await expect(firstProject).not.toHaveAttribute('aria-expanded');
		await expect(secondProject).toHaveAttribute('aria-expanded', 'false');
		await grouping('Projects', 'Flat List');
		await expect(projects).toHaveCount(0);
		await expect(createProjectAction).toBeVisible();
		await expect(chat.locator('[data-parent-section="recent"]').getByRole('button', { name: chatSession.title, exact: true })).toBeVisible();
		await expect(row).toHaveCount(1);

		const codeMode = mode.getByRole('button', { name: 'Code', exact: true });
		await codeMode.click();
		await expect(chat).toBeHidden();
		await expect(activity.locator('[data-action-id="sessions.open.projects"]')).toHaveCount(0);
		await expect(activity.locator('[data-action-id="sessions.open.artifacts"]')).toHaveCount(0);
		await expect(activity.locator('[data-action-id="sessions.newSession"]')).toBeVisible();
		expect((await newMenu()).some(item => item.label.startsWith('ChatGPT'))).toBe(false);
		const code = page.locator('.ash-sessions-list[data-mode="code"]');
		const codeProject = code.getByRole('button', { name: codeWorkspace.name, exact: true });
		const codeRow = code.locator(`[data-row-order-id="${session.sessionId}"]`);
		const conversation = codeRow.locator(':scope > button.ash-sessions-list-item');
		await expect(codeRow).toHaveAttribute('data-parent-project-id', codeWorkspace.projectId);
		await grouping('Projects', 'Flat List');
		await expect(code.locator('[data-section="projects"]')).toHaveCount(0);
		await expect(codeRow).toHaveAttribute('data-parent-section', 'recent');
		await grouping('Flat List', 'Projects');
		await mode.getByRole('button', { name: 'Chat / Agents', exact: true }).click();
		await expect(projects).toHaveCount(0);
		await grouping('Flat List', 'Projects');
		await expect(secondProject).toHaveAttribute('aria-expanded', 'false');
		await codeMode.click();
		await expect(codeRow).toHaveAttribute('data-parent-project-id', codeWorkspace.projectId);
		await expect(code.getByRole('button', { name: second.name, exact: true })).toHaveCount(0);
		await expect(code.getByRole('button', { name: chatSession.title, exact: true })).toHaveCount(0);
		await expect(conversation).toHaveText(title);
		await expect(codeProject).toHaveAttribute('aria-expanded', 'true');
		await codeProject.click();
		await expect(codeProject).toHaveAttribute('aria-expanded', 'false');
		await expect(conversation).toHaveCount(0);
		await codeProject.press('ArrowRight');
		await expect(conversation).toBeVisible();
		await conversation.click();
		await expect(conversation).toHaveAttribute('aria-current', 'page');
		const titleBar = page.locator('.ash-sessions-titlebar');
		await expect(titleBar.locator('.ash-sessions-titlebar-page-content')).toBeHidden();
		await expect(titleBar.locator('.ash-sessions-titlebar-widget').getByRole('button', { name: `More chat actions (${title})`, exact: true })).toBeVisible();
		await expect(code).toBeVisible();
		await conversation.click({ button: 'right' });
		await expectConversationMenu('code');
		const chatMode = mode.getByRole('button', { name: 'Chat / Agents', exact: true });
		// Switch without an outside pointer event, so dismissal must come from the sidebar.
		await chatMode.evaluate(button => (button as HTMLButtonElement).click());
		await expect(chat).toBeVisible();
		await expect(page.getByRole('menu')).toHaveCount(0);
		await codeMode.click();
		await conversation.press('Shift+F10');
		await expectConversationMenu('code');
		await page.getByRole('menuitem', { name: 'Remove from project', exact: true }).click();
		await expect.poll(() => members(codeWorkspace.projectId)).toEqual([]);
		expect(await members(second.projectId)).toEqual([chatSession.sessionId]);
		await expect(codeRow).not.toHaveAttribute('data-parent-project-id');
		await expect(codeRow).toHaveAttribute('data-parent-section', 'recent');
		const previousRow = code.locator(`[data-row-order-id="${previous.sessionId}"]`);
		await expect(previousRow).toHaveAttribute('data-parent-project-id', /.+/u);
		await conversation.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
		await expect(codeRow).toHaveAttribute('data-parent-section', 'pinned');
		await codeRow.dragTo(code.getByRole('button', { name: 'Recents', exact: true }));
		await expect(codeRow).toHaveAttribute('data-parent-section', 'recent');
	} finally {
		await connection.close();
	}
});

test('Sessions Projects opens its chats and continues the same conversation after Desktop relaunch', { tag: ['@electron-app-server'] }, async ({ application, target, testWorkspace, workbench, reloadWorkbench }, testInfo) => {
	test.setTimeout(120_000);
	const model = { provider: 'custom-project-chat-fixture', model: 'project-chat-fixture' };
	const reply = 'Project chat fixture reply';
	let receivedImage = false;
	const server = createServer((request, response) => {
		if (request.method === 'GET') {
			response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: model.model }] }));
			return;
		}
		let body = '';
		request.setEncoding('utf8');
		request.on('data', chunk => { body += chunk; });
		request.on('end', () => {
			receivedImage ||= body.includes('data:image/');
			const chunk = (delta: object, finish_reason: string | null) =>
				`data: ${JSON.stringify({ id: 'project-chat', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
			response.writeHead(200, { 'content-type': 'text/event-stream' }).end(chunk({ content: reply }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
		});
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	let connection: Awaited<ReturnType<typeof connectProfile>> | undefined;
	try {
		connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
		const client = connection.client;
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('Project chat model fixture has no port');
		const config = await client.request(APP_SERVER_METHODS['config/read'], {});
		await client.request(APP_SERVER_METHODS['provider/configure'], {
			commandId: randomUUID(), expectedRevision: config.revision, config: {
				connection: model.provider, provider: model.provider, baseUrl: `http://127.0.0.1:${address.port}/v1`,
				custom: { name: 'Project chat fixture', protocol: 'chatCompletions', order: 0, contextWindow: 272_000 },
				modelContext: { [model.model]: { contextWindow: 272_000 } },
			},
		});
		await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: model.provider, apiKey: 'synthetic-project-chat-key' });
		const configured = await client.request(APP_SERVER_METHODS['config/read'], {});
		await client.request(APP_SERVER_METHODS['config/update'], { commandId: randomUUID(), expectedRevision: configured.revision, model });
		await enableFixtureModel(workbench, model, 'en');
		const project = (await client.request(APP_SERVER_METHODS['project/create'], {
			commandId: randomUUID(), projectId: randomUUID(), name: 'Magnetism research', description: 'Compare magnetic materials.', materials: [],
		})).project;

		let page = await workbench.openAgentsWindow(target.kind);
		const projectsActivity = () => page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item');
		const openProject = async () => {
			await projectsActivity().click();
			const card = page.locator('.ash-projects-view').getByRole('button', { name: project.name, exact: true });
			await expect(card).toBeVisible();
			await card.click();
			await expect(page.locator('.ash-projects')).toHaveAccessibleName(project.name);
		};
		const sidebar = () => page.locator('.ash-projects-view');
		const projectName = () => sidebar().getByRole('button', { name: project.name, exact: true });
		const expandProject = async () => {
			if (await projectName().getAttribute('aria-expanded') === 'false') await projectName().press('ArrowRight');
			await expect(projectName()).toHaveAttribute('aria-expanded', 'true');
		};
		const projectChatRows = `[data-parent-project="project:${project.projectId}"] > .ash-chat-navigation-item:visible`;
		const sidebarChats = () => sidebar().locator(projectChatRows);
		const composer = () => page.locator('.ash-projects-composer');
		const activeChat = () => page.locator('.ash-native-chat-widget:visible .ash-chat:visible');
		const send = async (editor: Editor, text: string) => {
			await editor.input.focus();
			await editor.waitForTypeInEditor(text);
			await editor.input.press('Enter');
		};
		const prompts = ['Compare magnetic models.', 'Organize experiment data.'];
		const threadIds: string[] = [];
		await openProject();
		await expect(composer().getByRole('textbox', { name: 'New chat in project', exact: true })).toBeEditable();
		await expect(projectName()).not.toHaveAttribute('aria-expanded');
		await expect(sidebarChats()).toHaveCount(0);
		for (const prompt of prompts) {
			await composer().getByRole('button', { name: 'Select model', exact: true }).click();
			await page.getByRole('dialog', { name: 'Choose a chat model' }).getByRole('menuitemradio', { name: model.model, exact: true }).click();
			const input = new Editor(composer());
			if (prompt === prompts[0]) {
				await input.input.evaluate(element => {
					const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='), character => character.charCodeAt(0));
					const clipboard = new DataTransfer();
					clipboard.items.add(new File([bytes], 'project-image.png', { type: 'image/png' }));
					element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }));
				});
				await expect(composer().getByRole('button', { name: 'Preview project-image.png', exact: true }).locator('img')).toBeVisible();
			}
			await send(input, prompt);
			await expect(activeChat()).toContainText(reply);
			if (prompt === prompts[0]) expect(receivedImage).toBe(true);
			const threadId = (await activeChat().getAttribute('data-thread-id'))!;
			threadIds.push(threadId);
			const { sessions } = await client.request(APP_SERVER_METHODS['session/list'], {});
			const session = sessions.find(session => session.threads.some(thread => thread.threadId === threadId));
			expect(session).toBeDefined();
			expect(session?.kind).toBe('chat');
			await openProject();
			await expandProject();
			await expect(sidebarChats()).toHaveText(prompts.slice(0, threadIds.length).reverse());
		}
		expect(new Set(threadIds).size).toBe(2);
		await expect(sidebarChats().first()).toHaveAccessibleName(prompts[1]);
		await sidebarChats().first().focus();
		await page.keyboard.press('ArrowDown');
		await expect(sidebarChats().last()).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(activeChat()).toHaveAttribute('data-thread-id', threadIds[0]);
		await expect(projectsActivity()).toHaveAttribute('aria-current', 'page');
		await expect(sidebar()).toBeVisible();
		const titleBar = page.locator('.ash-sessions-titlebar');
		await expect(titleBar.locator('.ash-sessions-titlebar-page-content')).toBeHidden();
		await expect(titleBar.locator('.ash-sessions-titlebar-widget').getByRole('button', { name: `Chat actions (${prompts[0]})`, exact: true })).toBeVisible();
		await expect(projectName()).toHaveAttribute('aria-expanded', 'true');
		await expect(sidebar().locator('[data-parent-section="recent"] .ash-chat-navigation-item')).toHaveCount(0);
		await projectName().press('ArrowLeft');
		await expect(projectName()).toHaveAttribute('aria-expanded', 'false');
		await expect(sidebarChats()).toHaveCount(0);
		await projectName().press('ArrowRight');
		await expect(activeChat()).toHaveAttribute('data-thread-id', threadIds[0]);
		await expect(projectName()).toHaveAttribute('aria-expanded', 'true');
		await expect(sidebarChats()).toHaveText([...prompts].reverse());
		await projectName().press('ArrowRight');
		await expect(sidebarChats().first()).toBeFocused();
		await page.keyboard.press('ArrowLeft');
		await expect(projectName()).toBeFocused();
		await sidebarChats().first().press('Enter');
		await expect(activeChat()).toHaveAttribute('data-thread-id', threadIds[1]);
		await expect(sidebar()).toBeVisible();
		await projectName().press('Enter');
		await expect(projectName()).toHaveAttribute('aria-expanded', 'false');
		await expect(sidebarChats()).toHaveCount(0);
		await projectName().press('Enter');
		await expect(projectName()).toHaveAttribute('aria-expanded', 'true');
		await connection.close();
		connection = undefined;

		({ application, workbench } = await reloadWorkbench('quit'));
		page = await workbench.openAgentsWindow(target.kind);
		await projectsActivity().click();
		await expect(projectName()).toHaveAttribute('aria-expanded', 'true');
		await expect(sidebarChats()).toHaveText([...prompts].reverse());
		await page.screenshot({ path: testInfo.outputPath('project-chats-restored.png') });
		await sidebarChats().and(page.getByRole('button', { name: prompts[0], exact: true })).click();
		await expect(activeChat()).toHaveAttribute('data-thread-id', threadIds[0]);
		await expect(activeChat()).toContainText(prompts[0]);
		await send(new Editor(activeChat()), 'Continue the first project conversation.');
		await expect(activeChat().getByText(reply, { exact: true })).toHaveCount(2);
		await expect(activeChat()).toHaveAttribute('data-thread-id', threadIds[0]);
		await projectName().hover();
		await page.screenshot({ path: testInfo.outputPath('sidebar-project-chats-restored.png') });

		await openProject();
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		await expandProject();
		const card = page.locator('.ash-projects-view [data-project-id]').filter({ has: page.getByRole('button', { name: project.name, exact: true }) });
		await card.hover();
		await card.getByRole('button', { name: 'More project actions', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Chat / Agents', exact: true }).click();
		const chatSidebar = page.locator('.ash-chat-navigation-list:visible');
		const pinnedProject = chatSidebar.locator('.ash-chat-navigation-project[data-parent-section="pinned"]');
		await expect(pinnedProject).toContainText(project.name);
		await expect(pinnedProject.getByRole('button', { name: project.name, exact: true })).toHaveAttribute('aria-expanded', 'true');
		await expect(chatSidebar.locator(projectChatRows)).toHaveCount(2);
		const chatProjectRow = chatSidebar.locator(`[data-project-id="${project.projectId}"]`);
		const chatToolbar = chatProjectRow.getByRole('toolbar');
		await expect(chatToolbar.getByRole('button', { name: 'New chat in this project', exact: true }).locator('[data-ash-icon-id="add"]')).toBeAttached();
		await chatToolbar.getByRole('button', { name: 'Unpin project', exact: true }).press('Enter');
		await expect(chatProjectRow).toHaveAttribute('data-parent-section', 'projects');
		await expect(chatToolbar.getByRole('button', { name: 'More project actions', exact: true })).toBeFocused();

		const newChat = chatToolbar.getByRole('button', { name: 'New chat in this project', exact: true });
		await newChat.press('Enter');
		const projectDraft = new Editor(activeChat());
		await expect(projectDraft.input).toBeFocused();
		await expect(page.locator('.ash-projects')).toBeHidden();
		const projectPill = activeChat().locator('.ash-chat-input-project-pill.has-project');
		await expect(projectPill).toHaveText(project.name);
		await expect(projectPill.locator('[data-ash-icon-id="projects-filled"]')).toBeVisible();
		await expect(activeChat().locator('.ash-session-workspace-status')).toBeHidden();
		await projectPill.getByRole('button', { name: 'Clear project', exact: true }).press('Enter');
		const projectPicker = activeChat().getByRole('button', { name: 'Project', exact: true });
		await expect(projectPicker).toBeFocused();
		await projectPicker.press('Enter');
		await page.getByRole('searchbox', { name: 'Project', exact: true }).fill(project.name);
		await page.getByRole('menuitemradio', { name: project.name, exact: true }).press('Enter');
		await expect(projectPill.getByRole('button', { name: `Project: ${project.name}`, exact: true })).toBeFocused();
		await expect(chatSidebar.locator(projectChatRows)).toHaveCount(2);
		await activeChat().getByRole('button', { name: 'Select model', exact: true }).click();
		await page.getByRole('dialog', { name: 'Choose a chat model' }).getByRole('menuitemradio', { name: model.model, exact: true }).click();
		const newPrompt = 'Start a different chat from the project row.';
		await send(projectDraft, newPrompt);
		await expect(activeChat()).toContainText(reply);
		await expect(chatSidebar.locator(projectChatRows)).toHaveText([newPrompt, ...prompts]);
	} finally {
		try { await connection?.close(); }
		finally {
			server.closeAllConnections();
			await new Promise<void>(resolve => server.close(() => resolve()));
		}
	}
});

test.describe('Code project removal in Simplified Chinese', () => {
	test.use({
		backendConfiguration: '[desktop]\nworktree-keep-count = 1\n',
		electronUserSettings: { 'workbench.locale': 'zh-CN' },
		gitRepository: true,
	});

	test('removing a Code project archives its conversations and retains the Git worktrees', { tag: ['@electron-app-server'] }, async ({ application, target, testWorkspace, workbench }, testInfo) => {
		const root = testWorkspace.directory;
		const { client, close } = await connectProfile(application, undefined, root, workbench.page);
		try {
			const name = '分页';
			const createProject = async (projectName = name, withFolder = true) => (await client.request(APP_SERVER_METHODS['project/create'], {
				commandId: randomUUID(), projectId: randomUUID(), name: projectName, description: '', scope: 'code',
				materials: withFolder ? [{ kind: 'folder', path: pathToFileURL(root).href, name: basename(root) }] : [],
			})).project;
			const project = await createProject();
			const readProject = async () => (await client.request(APP_SERVER_METHODS['project/read'], { projectId: project.projectId })).project;
			const createSession = async (title: string) => {
				const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
					commandId: randomUUID(), kind: 'code', title, agent: { type: 'default' }, executionTarget: { type: 'local', root },
				});
				const { directory } = await client.request(APP_SERVER_METHODS['session/thread/read'], {
					sessionId: session.sessionId, threadId: session.threads[0]!.threadId,
				});
				if (directory?.type !== 'local' || directory.root === root) throw new Error('Expected a separate Git worktree');
				return { id: session.sessionId, checkout: directory.root };
			};
			const members = [await createSession('分页会话一'), await createSession('分页会话二')];
			const outside = await createSession('独立会话');
			expect(new Set([...members, outside].map(session => session.checkout)).size).toBe(3);
			const otherProject = await createProject('其他项目', false);
			await client.request(APP_SERVER_METHODS['project/session/link'], {
				commandId: randomUUID(), projectId: otherProject.projectId, expectedRevision: otherProject.revision, sessionId: outside.id,
			});
			for (const member of members) {
				await client.request(APP_SERVER_METHODS['project/session/link'], {
					commandId: randomUUID(), projectId: project.projectId, expectedRevision: (await readProject()).revision, sessionId: member.id,
				});
			}
			const generated = join(members[0].checkout, 'generated.txt');
			await writeFile(generated, 'project output\n');
			const statuses = async () => {
				const { sessions } = await client.request(APP_SERVER_METHODS['session/list'], {});
				return [...members, outside].map(({ id }) => sessions.find(session => session.sessionId === id)?.status);
			};
			const page = await workbench.openAgentsWindow(target.kind);
			await page.locator('.ash-window-mode-control').getByRole('button', { name: '代码', exact: true }).click();
			const row = page.getByRole('button', { name, exact: true });
			await expect(row.locator('[data-ash-icon-id="folder-opened"]')).toBeVisible();
			for (const { id } of members) {
				const member = page.locator(`[data-item="session:${id}"][data-parent-project-id="${project.projectId}"]`);
				await expect(member.locator('.ash-session-leading-icon')).toBeHidden();
				await expect(member.locator('.ash-sessions-list-item')).toHaveCSS('padding-inline-start', '4px');
			}
			const dialog = page.getByRole('dialog').filter({ hasText: '移除项目“分页”？' });
			const openRemove = async () => {
				await row.press('Shift+F10');
				await page.getByRole('menuitem', { name: '移除项目', exact: true }).press('Enter');
				await expect(dialog).toContainText('项目将永久移除，其中的会话将被归档。');
			};
			await openRemove();
			await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeFocused();
			await dialog.screenshot({ path: testInfo.outputPath('remove-project-zh-CN.png') });
			await page.keyboard.press('Escape');
			await expect(dialog).toHaveCount(0);
			await expect(row).toBeFocused();
			expect((await readProject()).status).toBe('active');
			expect(await statuses()).toEqual(['active', 'active', 'active']);

			await openRemove();
			await dialog.getByRole('button', { name: '移除', exact: true }).press('Enter');
			await expect(row).toHaveCount(0);
			await expect(readProject()).rejects.toThrow('ProjectNotFound');
			expect(await statuses()).toEqual(['archived', 'archived', 'active']);
			const added = await createProject();
			await expect(row).toBeVisible();
			expect(added.projectId).not.toBe(project.projectId);
			expect(added.sessionIds).toEqual([]);
			expect(await statuses()).toEqual(['archived', 'archived', 'active']);

			// Cleanup can remove the ordinary archived checkout even though both project checkouts are protected.
			await access(outside.checkout);
			await client.request(APP_SERVER_METHODS['session/request'], {
				commandId: randomUUID(), sessionId: outside.id, request: { type: 'archive' },
			});
			await expect(access(outside.checkout)).rejects.toMatchObject({ code: 'ENOENT' });
			for (const { checkout } of members) {
				expect(await readFile(join(checkout, 'main.ts'), 'utf8')).toBe('const value = 1;\n');
			}
			expect(await readFile(generated, 'utf8')).toBe('project output\n');
			expect(await readFile(testWorkspace.file, 'utf8')).toBe('const value = 1;\n');
		} finally {
			await close();
		}
	});
});

test.describe('Code folder projects in Simplified Chinese', () => {
	test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN' } });

	test('creating a Code project confirms missing folder grants together and reuses them in subsequent drafts', { tag: ['@electron-app-server'] }, async ({ application, target, testWorkspace, workbench }, testInfo) => {
		if (!('windows' in application)) throw new Error('Code project creation requires the desktop file dialog');
		const directory = await realpath(testWorkspace.directory);
		const connection = await connectProfile(application, undefined, directory, workbench.page, { directoryGrantsHost: true });
		const folder = await realpath(await mkdtemp(join(tmpdir(), 'ash-code-project-')));
		const secondFolder = await realpath(await mkdtemp(join(tmpdir(), 'ash-code-project-second-')));
		const original = await application.evaluateHandle(({ dialog }) => dialog.showOpenDialog);
		try {
			const config = await connection.client.request(APP_SERVER_METHODS['config/read'], {});
			await connection.client.request(APP_SERVER_METHODS['config/directoryGrants/set'], {
				path: folder, expectedRevision: config.revision, commandId: randomUUID(), permissions: [...RESTRICTED_DIR_PERMISSIONS],
			});
			const { session } = await connection.client.request(APP_SERVER_METHODS['session/create'], {
				commandId: randomUUID(), kind: 'code', title: 'Previous Code conversation',
				agent: { type: 'default' }, executionTarget: { type: 'local', root: directory },
			});
			await application.evaluate(({ dialog }, paths) => {
				dialog.showOpenDialog = async (windowOrOptions: BaseWindow | OpenDialogOptions, options?: OpenDialogOptions) => {
					const request = options ?? windowOrOptions;
					if (!('properties' in request) || !request.properties?.includes('multiSelections')) throw new Error('Project picker must accept multiple folders');
					return { canceled: false, filePaths: paths };
				};
			}, [folder, secondFolder, directory]);
			const page = await workbench.openAgentsWindow(target.kind, 'code');
			const previous = page.locator(`[data-item="session:${session.sessionId}"] > button.ash-sessions-list-item`);
			await previous.click();
			const active = page.locator('.ash-sessions-chat-slot.active:visible .ash-chat:visible');
			await expect(active).toHaveAttribute('data-thread-id', session.threads[0]!.threadId);
			const projectToolbar = page.locator('.ash-sessions-list[data-mode="code"]:visible [data-section="projects"]');
			const newProject = projectToolbar.getByRole('button', { name: '创建项目', exact: true });
			const dialog = page.getByRole('dialog', { name: '创建项目', exact: true });
			const submit = dialog.getByRole('button', { name: '创建', exact: true });
			const workspace = active.locator('.ash-sessions-workspace-picker');
			const newSession = page.locator('[data-action-id="sessions.newSession"] button');
			const projectName = dialog.getByRole('textbox');

			await newProject.press('Enter');
			await projectName.fill('New Code project');
			await dialog.getByRole('button', { name: '添加文件夹', exact: true }).click();
			await expect(dialog.getByRole('list', { name: '源文件夹' }).getByText(basename(folder), { exact: true })).toBeVisible();
			await submit.click();
			const trust = page.getByRole('dialog', { name: '是否信任这些文件夹？', exact: true });
			const trustAndOpen = trust.getByRole('button', { name: '信任文件夹', exact: true });
			const cancelTrust = trust.getByRole('button', { name: '取消', exact: true });
			await expect(trust.getByRole('listitem')).toHaveText([folder, secondFolder]);
			await expect(trust.getByRole('button')).toHaveCount(2);
			await expect(cancelTrust).toBeFocused();
			await trust.screenshot({ path: testInfo.outputPath('project-folder-trust.png') });
			await cancelTrust.click();
			await expect(projectName).toHaveValue('New Code project');
			await expect(projectName).toBeFocused();
			await expect(active).toHaveAttribute('data-thread-id', session.threads[0]!.threadId);
			const { projects } = await connection.client.request(APP_SERVER_METHODS['project/list'], { scope: 'code' });
			expect(projects.some(project => project.name === 'New Code project')).toBe(false);
			const unchangedGrant = await connection.client.request(APP_SERVER_METHODS['config/directoryGrants/read'], { path: folder });
			expect(unchangedGrant.permissions?.toSorted()).toEqual([...RESTRICTED_DIR_PERMISSIONS].sort());
			expect((await connection.client.request(APP_SERVER_METHODS['config/directoryGrants/read'], { path: secondFolder })).permissions).toBeFalsy();

			await submit.click();
			await trustAndOpen.click();
			await expect(active).toHaveAttribute('data-untitled-session-id', /.+/u);
			await expect(workspace).toHaveText('New Code project');
			await expect(workspace).toHaveAccessibleName(`项目：New Code project ${folder}`);
			const composer = new Editor(active).input;
			await expect(composer).toBeFocused();
			for (const path of [folder, secondFolder]) {
				const grant = await connection.client.request(APP_SERVER_METHODS['config/directoryGrants/read'], { path });
				expect(grant.permissions?.toSorted()).toEqual([...DEVELOPMENT_DIR_PERMISSIONS].sort());
			}
			await composer.press('Alt+F1');
			await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/信任对话框会列出所有仍需授权的源文件夹/u);
			await page.keyboard.press('Escape');

			const draftId = await active.getAttribute('data-untitled-session-id');
			await newSession.click();
			await expect(active).not.toHaveAttribute('data-untitled-session-id', draftId!);
			await expect(workspace).toHaveAccessibleName(`项目：New Code project ${folder}`);
			await previous.click();
			await expect(active).toHaveAttribute('data-thread-id', session.threads[0]!.threadId);

			await application.evaluate(({ dialog }, path) => {
				dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
			}, secondFolder);
			await projectToolbar.hover();
			await newProject.click();
			await projectName.fill('Project using a trusted folder');
			await dialog.getByRole('button', { name: '添加文件夹', exact: true }).click();
			await submit.click();
			await expect(workspace).toHaveAccessibleName(`项目：Project using a trusted folder ${secondFolder}`);
			await expect(page.getByRole('dialog', { name: /是否信任/u })).toHaveCount(0);

			await projectToolbar.hover();
			await newProject.click();
			await projectName.fill('Project awaiting a source folder');
			await submit.click();
			await expect(workspace).toHaveAccessibleName('Project awaiting a source folder');
			await newSession.click();
			await expect(workspace).toHaveAccessibleName('Project awaiting a source folder');
		} finally {
			await application.evaluate(({ dialog }, saved) => { dialog.showOpenDialog = saved; }, original);
			await original.dispose();
			await connection.close();
			await Promise.all([folder, secondFolder].map(path => rm(path, { recursive: true, force: true })));
		}
	});

	test('legacy Code folders get persisted projects and the shared menu before interaction', { tag: ['@electron-app-server'] }, async ({ application, target, testWorkspace, workbench }) => {
		const directory = await realpath(testWorkspace.directory);
		const connection = await connectProfile(application, undefined, directory, workbench.page);
		try {
			const { client } = connection;
			const sessionIds: string[] = [];
			for (const title of ['First workspace conversation', 'Second workspace conversation']) {
				const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
					commandId: randomUUID(), kind: 'code', title, agent: { type: 'default' }, executionTarget: { type: 'local', root: directory },
				});
				sessionIds.push(session.sessionId);
			}
			const codeProjects = async () => (await client.request(APP_SERVER_METHODS['project/list'], { scope: 'code' })).projects;
			expect(await codeProjects()).toEqual([]);
			let page = await workbench.openAgentsWindow(target.kind);
			const openCode = () => page.locator('.ash-window-mode-control').getByRole('button', { name: '代码', exact: true }).click();
			await openCode();
			for (const id of sessionIds) {
				await expect(page.locator(`[data-item="session:${id}"]`)).toHaveAttribute('data-parent-project-id', /.+/u);
			}
			const projects = await codeProjects();
			expect(projects).toHaveLength(1);
			const { project } = await client.request(APP_SERVER_METHODS['project/read'], { scope: 'code', projectId: projects[0]!.projectId });
			expect(project.name).toBe(basename(directory));
			expect(project.materials).toEqual([{ kind: 'folder', name: basename(directory), path: pathToFileURL(directory).toString() }]);
			expect([...project.sessionIds].sort()).toEqual([...sessionIds].sort());
			expect((await client.request(APP_SERVER_METHODS['project/list'], { scope: 'chat' })).projects).toEqual([]);
			const guide = page.locator(`.ash-tree-indent-guide[data-tree-parent-id="section:project:${project.projectId}"]`);
			await expect(guide.first()).toHaveCSS('border-left-color', 'rgba(0, 0, 0, 0)');

			const projectRow = () => page.locator(`[data-project-id="${project.projectId}"]`);
			const header = () => projectRow().getByRole('button', { name: project.name, exact: true });
			const toolbar = projectRow().getByRole('toolbar');
			const newConversation = toolbar.getByRole('button', { name: '在此项目中新建对话', exact: true });
			const more = toolbar.getByRole('button', { name: '更多项目操作', exact: true });
			const expectProjectMenu = () => expect(page.getByRole('menuitem')).toHaveText([
				'在此项目中新建对话', '置顶', '编辑', '机器人管理', '归档', '删除',
			]);
			await header().press('Tab');
			await expect(more).toBeFocused();
			await page.keyboard.press('Tab');
			await expect(newConversation).toBeFocused();
			await header().click({ button: 'right' });
			await expectProjectMenu();
			await page.keyboard.press('Escape');
			await header().press('Shift+F10');
			await expectProjectMenu();
			await page.getByRole('menuitem', { name: '置顶', exact: true }).press('Enter');
			await expect(projectRow()).toHaveAttribute('data-parent-section', 'pinned');
			await expect(newConversation).toBeVisible();
			await toolbar.getByRole('button', { name: '取消置顶项目', exact: true }).press('Enter');
			await expect(projectRow()).toHaveAttribute('data-parent-section', 'projects');
			await expect(more).toBeFocused();
			await header().press('Shift+F10');
			await expectProjectMenu();
			await page.getByRole('menuitem', { name: '编辑', exact: true }).click();
			const edit = page.getByRole('dialog', { name: '编辑', exact: true });
			await expect(edit.getByRole('textbox')).toHaveValue(project.name);
			await expect(edit.getByRole('list', { name: '源文件夹' }).getByText(basename(directory), { exact: true })).toBeVisible();
			await edit.getByRole('button', { name: '取消', exact: true }).click();
			await expect(header()).toBeFocused();

			const row = page.locator(`[data-item="session:${sessionIds[0]}"]`).locator(':scope > button.ash-sessions-list-item');
			await row.press('Shift+F10');
			for (const name of ['重命名', '从项目中移除', '比较 Agent…', '显示对话回顾']) {
				await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
			}
			await page.keyboard.press('Escape');
			await expect(row).toBeFocused();

			page = await workbench.reopenAgentsWindow(application, page);
			await openCode();
			await header().press('Shift+F10');
			await expectProjectMenu();
			await page.getByRole('menuitem', { name: '删除', exact: true }).click();
			await page.getByRole('dialog').getByRole('button', { name: '删除', exact: true }).click();
			await expect.poll(codeProjects).toEqual([]);

			page = await workbench.reopenAgentsWindow(application, page);
			await openCode();
			for (const id of sessionIds) {
				await expect(page.locator(`[data-item="session:${id}"]`)).toHaveAttribute('data-parent-section', 'recent');
			}
			expect(await codeProjects()).toEqual([]);
		} finally {
			await connection.close();
		}
	});
});

test.describe('Projects sorting persistence', () => {
	test.use({ electronArgs: ['--agents-window'], electronUserSettings: { 'workbench.locale': 'zh-CN', 'workbench.colorTheme': 'ash-light' } });

	test('Sessions Projects remembers sorting across page changes and Desktop relaunch', { tag: ['@electron-app-server'] }, async ({ workbench, reloadWorkbench }, testInfo) => {
		test.setTimeout(90_000);
		let page = workbench.page;
		const openProjects = async () => {
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			await expect(page.locator('.ash-projects')).toBeVisible();
		};
		const filter = () => page.getByRole('toolbar', { name: '项目操作', exact: true }).getByRole('button', { name: '筛选项目', exact: true });
		const showSort = async () => {
			await filter().click();
			const menu = page.locator('.ash-sessions-list-menu');
			await menu.getByRole('menuitem', { name: /^排序方式 / }).press('ArrowRight');
			return menu;
		};
		const assertSelected = async (label: string) => {
			const menu = await showSort();
			await expect(menu.getByRole('menuitemradio', { name: label, exact: true })).toHaveAttribute('aria-checked', 'true');
			await expect(menu.locator('[aria-checked="true"]')).toHaveCount(1);
			await page.keyboard.press('ArrowLeft');
			await page.keyboard.press('Escape');
		};
		await openProjects();
		for (const name of ['Alpha', 'Zebra']) {
			await page.getByRole('toolbar', { name: '项目操作', exact: true }).getByRole('button', { name: '创建项目', exact: true }).click();
			const dialog = page.getByRole('dialog', { name: '创建项目' });
			await dialog.getByRole('textbox', { name: '你正在做什么？', exact: true }).fill(name);
			await dialog.getByRole('button', { name: '创建', exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await expect(page.locator('.ash-projects').getByRole('textbox', { name: '在项目中新建聊天', exact: true })).toBeVisible();
			await openProjects();
			await expect(page.locator('.ash-projects-view [data-project-id] .ash-sessions-list-section-toggle time')).toHaveCount(0);
		}
		for (const { label, order } of [
			{ label: '按名称', order: ['Alpha', 'Zebra'] },
			{ label: '最近更新', order: ['Zebra', 'Alpha'] },
			{ label: '创建时间', order: ['Zebra', 'Alpha'] },
		]) {
			await (await showSort()).getByRole('menuitemradio', { name: label, exact: true }).click();
			await page.locator('.ash-sessions-activity-content').getByRole('button', { name: '新建聊天', exact: true }).click();
			await openProjects();
			await expect(page.locator('.ash-projects-view [data-project-id] .ash-sessions-list-section-toggle .ash-sessions-list-section-label')).toHaveText(order);
			await assertSelected(label);
		}
		({ workbench } = await reloadWorkbench());
		page = workbench.page;
		await openProjects();
		await expect(page.locator('.ash-projects-view [data-project-id] .ash-sessions-list-section-toggle .ash-sessions-list-section-label')).toHaveText(['Zebra', 'Alpha']);
		await assertSelected('创建时间');
		await filter().focus();
		await page.keyboard.press('Alt+F1');
		await expect(page.getByRole('dialog').getByRole('textbox')).toHaveValue(/所选排序方式会保存在当前用户配置中/);
		await page.keyboard.press('Escape');
		await page.screenshot({ path: testInfo.outputPath('projects-sort-restored.png') });
	});
});

test(
	'Sessions Projects renames through Project settings and persists across reopened windows',
	{ tag: ['@browser-app-server', '@electron-app-server'] },
	async ({ application, target, workbench }, testInfo) => {
		let page = await workbench.openAgentsWindow(target.kind);
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		await page.getByRole('toolbar', { name: 'Project actions', exact: true }).getByRole('button', { name: 'Create project', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Create a project' });
		await dialog
			.getByRole('textbox', { name: 'What are you working on?', exact: true })
			.fill('Project settings fixture');
		await new Editor(dialog).waitForEditorFocus();
		await page.keyboard.insertText('Keep the project goals when renaming.');
		await dialog.getByRole('button', { name: 'Create', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		const projects = () => page.locator('.ash-projects');
		const header = () => projects().locator('.ash-projects-page-header');
		const more = header().getByRole('button', { name: 'More project actions', exact: true });
		const overview = header().getByRole('tab', { name: 'Overview', exact: true });
		await expect(overview).toHaveAttribute('aria-selected', 'true');
		await expect(page.locator('.ash-sessions-titlebar .ash-projects-page-header')).toHaveCount(0);
		const [tabBounds, moreBounds, headerBounds] = await Promise.all([
			overview.boundingBox(), more.boundingBox(), header().boundingBox(),
		]);
		const centerY = (bounds: NonNullable<typeof tabBounds>) => bounds.y + bounds.height / 2;
		expect(Math.abs(centerY(tabBounds!) - centerY(moreBounds!))).toBeLessThanOrEqual(1);
		expect(tabBounds!.y - headerBounds!.y).toBeGreaterThanOrEqual(8);
		expect(tabBounds!.x - headerBounds!.x).toBeCloseTo(8);
		expect(headerBounds!.x + headerBounds!.width - moreBounds!.x - moreBounds!.width).toBeCloseTo(8);
		await header().getByRole('tab', { name: 'Sources', exact: true }).click();
		await expect(projects().getByRole('region', { name: 'Context', exact: true })).toBeVisible();
		const sidebarRow = page.locator('.ash-projects-view [data-project-id]').filter({
			has: page.getByRole('button', { name: 'Project settings fixture', exact: true }),
		});
		const sidebarMore = sidebarRow.getByRole('button', { name: 'More project actions', exact: true });
		const projectSettings = page.getByRole('menuitem', { name: 'Project settings', exact: true });
		const projectMenu = page.getByRole('menu').filter({ has: projectSettings });
		await sidebarMore.press('Enter');
		await expect(projectMenu).toHaveCSS('min-width', '0px');
		await page.screenshot({ path: testInfo.outputPath('project-sidebar-menu.png') });
		await page.keyboard.press('Escape');
		await expect(sidebarMore).toBeFocused();
		await more.press('Enter');
		await expect(projectMenu).toHaveCSS('min-width', '0px');
		await projectSettings.press('Enter');
		const settings = page.getByRole('dialog', { name: 'Project settings', exact: true });
		const input = settings.getByRole('textbox', { name: 'What are you working on?', exact: true });
		await expect(input).toHaveValue('Project settings fixture');
		await input.fill('  Renamed project  ');
		await settings.getByRole('button', { name: 'Save changes', exact: true }).click();
		await expect(settings).toHaveCount(0);
		await expect(more).toBeFocused();
		await expect(projects()).toHaveAccessibleName('Renamed project');
		await expect(header().getByRole('tab', { name: 'Sources', exact: true })).toHaveAttribute('aria-selected', 'true');
		await more.click();
		await page.getByRole('menuitem', { name: 'Project memory', exact: true }).click();
		const memory = page.getByRole('dialog', { name: 'Project memory', exact: true });
		await expect(memory).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(memory).toHaveCount(0);
		await expect(more).toBeFocused();
		await header().getByRole('button', { name: 'Pin project', exact: true }).click();
		await expect(header().getByRole('button', { name: 'Unpin project', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await page.screenshot({ path: testInfo.outputPath('project-sources-pinned.png') });
		page = await workbench.reopenAgentsWindow(application, page);
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		await page.locator('.ash-projects-view').getByRole('button', { name: 'Renamed project', exact: true }).click();
		await expect(projects()).toHaveAccessibleName('Renamed project');
		await expect(header().getByRole('button', { name: 'Unpin project', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await expect(projects().locator('.ash-projects-description')).toHaveText('Keep the project goals when renaming.');
	},
);

test('Sessions Projects replaces material categories and supports keyboard creation', async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind);
	const navigation = page.locator('.ash-sessions-activity-content');
	await navigation.getByRole('button', { name: 'Projects', exact: true }).click();
	const projects = page.locator('.ash-projects');
	await expect(projects).toBeVisible();
	await expect(projects.getByRole('heading', { name: 'No project selected', exact: true })).toBeVisible();
	const breadcrumb = page.locator('.ash-sessions-titlebar').getByRole('navigation', { name: 'Project navigation' });
	await expect(breadcrumb).toHaveCount(0);
	await expect(page.locator('.ash-sessions-titlebar-page-content')).toBeHidden();
	await expect(projects.getByRole('navigation', { name: 'Project navigation' })).toHaveCount(0);
	await expect(page.getByRole('region', { name: 'Primary sidebar', exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Library', exact: true })).toHaveCount(0);
	await expect(projects.getByRole('button', { name: 'Import', exact: true })).toHaveCount(0);
	await page.getByRole('toolbar', { name: 'Project actions', exact: true }).getByRole('button', { name: 'Create project', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Create a project' });
	await expect(dialog.getByRole('textbox', { name: 'What are you working on?' })).toBeFocused();
	await expect(dialog.getByRole('button', { name: 'Create', exact: true })).toBeDisabled();
	await dialog.getByRole('textbox', { name: 'What are you working on?' }).fill('Design research');
	await expect(dialog.getByRole('button', { name: 'Create', exact: true })).toBeEnabled();
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Discard', exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole('toolbar', { name: 'Project actions', exact: true }).getByRole('button', { name: 'Create project', exact: true })).toBeFocused();
	await page.keyboard.press('Alt+F1');
	const help = page.getByRole('dialog', { name: 'Accessibility Help', exact: true });
	await expect(help.getByRole('textbox')).toHaveValue(/Use Tab to reach the project actions toolbar/);
	await page.keyboard.press('Escape');
	await navigation.getByRole('button', { name: 'New Chat', exact: true }).click();
	await expect(breadcrumb).toHaveCount(0);
	await expect(page.getByRole('region', { name: 'Primary sidebar', exact: true })).toBeVisible();
	await navigation.getByRole('button', { name: 'Projects', exact: true }).click();
	await expect(projects).toBeVisible();
	await expect(breadcrumb).toHaveCount(0);
	await expect(page.getByRole('region', { name: 'Primary sidebar', exact: true })).toBeVisible();
});

test('Sessions Projects protects an unsaved form from keyboard page switching', async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind);
	const navigation = page.locator('.ash-sessions-activity-content');
	const nextPage = navigation.getByRole('button', { name: 'New Chat', exact: true });
	await navigation.getByRole('button', { name: 'Projects', exact: true }).click();
	const projects = page.locator('.ash-projects');
	const create = page.getByRole('toolbar', { name: 'Project actions', exact: true }).getByRole('button', { name: 'Create project', exact: true });
	await create.click();
	const form = page.getByRole('dialog', { name: 'Create a project' });
	const name = form.getByRole('textbox', { name: 'What are you working on?' });
	await expect(name).toBeFocused();
	await name.fill('Unsaved project');
	const confirmation = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
	const keep = confirmation.getByRole('button', { name: 'Keep editing' });
	const focusNewFromForm = async () => {
		for (let i = 0; i < 30 && !await navigation.locator(':focus').count(); i++) {
			await page.keyboard.press('Tab');
		}
		await expect(navigation.locator(':focus')).toHaveCount(1);
		await page.keyboard.press('Home');
		await expect(nextPage).toBeFocused();
	};

	await focusNewFromForm();
	await page.keyboard.press('Enter');
	await expect(keep).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(confirmation).toHaveCount(0);
	await expect(form.locator(':focus')).toHaveCount(1);
	await expect(name).toHaveValue('Unsaved project');
	await expect(projects).toBeVisible();

	await focusNewFromForm();
	await page.keyboard.press('Space');
	await expect(keep).toBeFocused();
	await confirmation.getByRole('button', { name: 'Discard', exact: true }).press('Enter');
	await expect(form).toHaveCount(0);
	await expect(create).toBeFocused();
	await expect(projects).toBeVisible();
	await nextPage.press('Space');
	await expect(projects).toBeHidden();
});

test('Sessions Projects persists instructions through a real backend and reopened window', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ application, target, workbench }, testInfo) => {
	let page = await workbench.openAgentsWindow(target.kind);
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Projects', exact: true }).click();
	let projects = page.locator('.ash-projects');
	await expect(projects.getByText('No project selected', { exact: true })).toBeVisible();
	await expect(projects.getByRole('tablist')).toHaveCount(0);
	await page.screenshot({ path: testInfo.outputPath('projects-empty.png') });
	await page.getByRole('toolbar', { name: 'Project actions', exact: true }).getByRole('button', { name: 'Create project', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Create a project' });
	await dialog.getByRole('textbox', { name: 'What are you working on?' }).fill('Research workspace');
	await new Editor(dialog).waitForEditorFocus();
	await page.keyboard.insertText('Collect images, papers and working documents.');
	await page.screenshot({ path: testInfo.outputPath('projects-create.png') });
	await dialog.getByRole('button', { name: 'Create', exact: true }).click();
	await expect(dialog).toHaveCount(0);
	const projectCard = page.locator('.ash-projects-view').getByRole('button', { name: 'Research workspace', exact: true });
	await projectCard.hover();
	expect(await projectCard.evaluate(button => ({
		expanded: button.getAttribute('aria-expanded'),
		icon: getComputedStyle(button.querySelector('[data-ash-icon-id="projects"]')!).visibility,
	}))).toEqual({ expanded: null, icon: 'visible' });
	await expect(projects.getByRole('heading', { level: 1 })).toHaveCount(0);
	await expect(projects).toHaveAccessibleName('Research workspace');
	await expect(projects.getByRole('tab', { name: 'Overview', exact: true })).toHaveAttribute('aria-selected', 'true');
	await page.screenshot({ path: testInfo.outputPath('projects-detail.png') });
	await expect(projects.getByText('Collect images, papers and working documents.', { exact: true })).toBeVisible();
	await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
	await expect(projects.getByRole('tablist')).toHaveCount(0);
	await expect(projects.getByRole('heading', { name: 'No project selected', exact: true })).toBeVisible();
	await expect(projectCard.locator('time')).toHaveCount(0);
	await projectCard.hover();
	await expect(projectCard.locator('[data-ash-icon-id="projects"]')).toHaveCSS('visibility', 'visible');
	const preview = page.getByRole('tooltip').locator('.ash-sessions-list-preview');
	await expect(preview.locator('.ash-sessions-list-preview-heading time')).toBeVisible();
	await expect(preview.getByText('Collect images, papers and working documents.', { exact: true })).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('projects-hover-preview.png') });
	await page.locator('.ash-sessions-titlebar').getByRole('button', { name: 'Global Search', exact: true }).click();
	const search = page.locator('.ash-sessions-search-dialog');
	await search.getByRole('combobox').fill('Research workspace');
	await search.getByRole('option', { name: /Research workspace/ }).click();
	const editInstructions = projects.getByRole('button', { name: 'Edit instructions', exact: true });
	await editInstructions.press('Enter');
	const edit = page.getByRole('dialog', { name: 'Set project instructions', exact: true });
	const instructions = new Editor(edit);
	await instructions.waitForEditorContents(contents => contents === 'Collect images, papers and working documents.');
	await expect(instructions.input).toBeFocused();
	await page.screenshot({ path: testInfo.outputPath('projects-instructions.png') });
	await instructions.input.press('ControlOrMeta+a');
	await page.keyboard.insertText('Organize the final evidence.');
	await edit.getByRole('button', { name: 'Save instructions', exact: true }).click();
	await expect(editInstructions).toBeFocused();
	await expect(edit).toHaveCount(0);
	page = await workbench.reopenAgentsWindow(application, page);
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Projects', exact: true }).click();
	projects = page.locator('.ash-projects');
	await page.locator('.ash-projects-view').getByRole('button', { name: 'Research workspace', exact: true }).click();
	await expect(projects.getByText('Organize the final evidence.', { exact: true })).toBeVisible();
	await expect(page.getByRole('region', { name: 'Primary sidebar', exact: true })).toBeVisible();
	if (target.kind === 'browser') { await page.setViewportSize({ width: 720, height: 780 }); }
	else {
		if (!('windows' in application)) { throw new Error('Expected Electron application'); }
		const window = await application.browserWindow(page);
		await window.evaluate(value => value.setSize(720, 780));
	}
	await expect(projects).toHaveClass(/narrow/);
	await expect.poll(() => projects.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
	await expect(projects.locator('.ash-projects-composer')).toBeInViewport();
	await projects.getByRole('tab', { name: 'Sources', exact: true }).click();
	await expect(projects.getByRole('region', { name: 'Context', exact: true })).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('projects-narrow.png') });
});


test('Sessions Projects card actions persist pins, merge gallery edits, archive and delete without removing source files', { tag: ['@electron-app-server'] }, async ({ application, target, testWorkspace, workbench, webAppServer, reloadWorkbench }) => {
	test.setTimeout(90_000);
	let connection = await connectProfile(application, webAppServer, testWorkspace.directory, workbench.page);
	const sourcePath = join(testWorkspace.directory, 'retained-project-source.txt');
	const source = 'Project source bytes are independently owned.';
	await writeFile(sourcePath, source);
	try {
		let { client } = connection;
		const first = (await client.request(APP_SERVER_METHODS['project/create'], {
			commandId: randomUUID(), projectId: randomUUID(), name: 'Review plan', description: 'Original goals', materials: [],
		})).project;
		const second = (await client.request(APP_SERVER_METHODS['project/create'], {
			commandId: randomUUID(), projectId: randomUUID(), name: 'Source archive', description: '',
			materials: [{ name: 'retained-project-source.txt', kind: 'file', path: pathToFileURL(sourcePath).toString(), sizeBytes: Buffer.byteLength(source) }],
		})).project;
		let page = await workbench.openAgentsWindow(target.kind);
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const rowFor = (name: string) => page.locator('.ash-projects-view [data-project-id]').filter({ has: page.getByRole('button', { name, exact: true }) });
		const openMenu = async (name: string) => {
			const row = rowFor(name);
			await row.hover();
			await row.getByRole('button', { name: 'More project actions', exact: true }).click();
			return page.getByRole('menu');
		};
		await page.locator('.ash-projects').focus();
		await page.locator('.ash-projects-empty h2').hover();
		await expect(rowFor(first.name).getByRole('toolbar')).toHaveCSS('opacity', '0');
		await (await openMenu(first.name)).getByRole('menuitem', { name: 'Pin', exact: true }).click();
		await connection.close();
		({ application, workbench } = await reloadWorkbench('quit'));
		connection = await connectProfile(application, webAppServer, testWorkspace.directory, workbench.page);
		client = connection.client;
		page = await workbench.openAgentsWindow(target.kind);
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const menu = await openMenu(first.name);
		await expect(menu.getByRole('menuitem')).toHaveText(['Unpin', 'Project settings', 'Archive', 'Delete']);
		await menu.getByRole('menuitem', { name: 'Project settings', exact: true }).click();
		const edit = page.getByRole('dialog', { name: 'Project settings', exact: true });
		await edit.getByRole('textbox', { name: 'What are you working on?' }).fill('Revised review plan');
		await client.request(APP_SERVER_METHODS['project/details/update'], {
			commandId: randomUUID(), projectId: first.projectId, expectedRevision: first.revision,
			name: first.name, description: 'Goals from another window', materials: [],
		});
		await edit.getByRole('button', { name: 'Save changes', exact: true }).click();
		await expect(edit.getByRole('button', { name: 'Reload and merge', exact: true })).toBeFocused();
		await edit.getByRole('button', { name: 'Reload and merge', exact: true }).click();
		await new Editor(edit).waitForEditorContents(contents => contents === 'Goals from another window');
		await edit.getByRole('button', { name: 'Save changes', exact: true }).click();
		await expect(edit).toHaveCount(0);
		await expect(page.locator('.ash-projects-empty h2')).toHaveText('No project selected');
		const revisedMenu = await openMenu('Revised review plan');
		await expect(revisedMenu.getByRole('menuitem', { name: 'Unpin', exact: true })).toBeVisible();
		await revisedMenu.getByRole('menuitem', { name: 'Archive', exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Archive', exact: true }).click();
		await expect(rowFor('Revised review plan')).toHaveCount(0);
		expect((await client.request(APP_SERVER_METHODS['project/read'], { projectId: first.projectId })).project.status).toBe('archived');
		await (await openMenu(second.name)).getByRole('menuitem', { name: 'Delete', exact: true }).click();
		const confirm = page.getByRole('dialog', { name: 'Confirm', exact: true });
		await expect(confirm).toContainText('Conversations and source files will be kept.');
		await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
		await expect(rowFor(second.name)).toHaveCount(1);
		await (await openMenu(second.name)).getByRole('menuitem', { name: 'Delete', exact: true }).click();
		await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
		await expect(rowFor(second.name)).toHaveCount(0);
		await expect(page.locator('.ash-projects').getByText('No project selected', { exact: true })).toBeVisible();
		expect((await client.request(APP_SERVER_METHODS['project/list'], {})).projects.map(project => project.projectId)).toEqual([first.projectId]);
		expect(await readFile(sourcePath, 'utf8')).toBe(source);
	} finally {
		await connection.close();
	}
});

test('Sessions Projects persists imported file sizes across window reopen', { tag: ['@electron-app-server'] }, async ({ application, target, testWorkspace, workbench }) => {
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = connection;
		const { project } = await client.request(APP_SERVER_METHODS['project/create'], {
			commandId: randomUUID(), projectId: randomUUID(), name: 'Mixed materials', description: '', materials: [], scope: 'chat',
		});
		const directory = await realpath(testWorkspace.directory);
		const files = [
			{ name: 'paper.pdf', content: 'Project source material', display: '23B' },
			{ name: 'notes.txt', content: '季节', display: '6B' },
			{ name: 'data.csv', content: '', display: '0B' },
		];
		await Promise.all(files.map(file => writeFile(join(directory, file.name), file.content)));
		let page = await workbench.openAgentsWindow(target.kind);
		const openContext = async () => {
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			const projects = page.locator('.ash-projects');
			await page.locator('.ash-projects-view').getByRole('button', { name: project.name, exact: true }).click();
			await projects.getByRole('tab', { name: 'Sources', exact: true }).click();
			return projects.getByRole('region', { name: 'Context', exact: true });
		};
		let materials = await openContext();
		await materials.getByRole('button', { name: 'Add project materials', exact: true }).click();
		const chooser = page.waitForEvent('filechooser');
		await page.getByRole('menuitem', { name: 'Upload or add files', exact: true }).click();
		await (await chooser).setFiles(files.map(file => join(directory, file.name)));
		for (const file of files) {
			await expect(materials.getByRole('button', { name: file.name, exact: true })).toHaveAccessibleDescription(new RegExp(file.display));
		}
		const saved = await client.request(APP_SERVER_METHODS['project/read'], { projectId: project.projectId });
		expect(saved.project.materials).toEqual(expect.arrayContaining(files.map(file => ({
			name: file.name, kind: 'file', path: pathToFileURL(join(directory, file.name)).toString(), sizeBytes: Buffer.byteLength(file.content),
		}))));
		page = await workbench.reopenAgentsWindow(application, page);
		materials = await openContext();
		for (const file of files) {
			await expect(materials.getByRole('button', { name: file.name, exact: true })).toHaveAccessibleDescription(new RegExp(file.display));
		}
		await materials.getByRole('checkbox', { name: 'Select paper.pdf', exact: true }).check();
		await materials.getByRole('button', { name: 'Remove selected (1)', exact: true }).click();
		const confirm = page.getByRole('dialog').filter({ hasText: 'Remove paper.pdf from this project?' });
		await confirm.getByRole('button', { name: 'Remove', exact: true }).click();
		await expect(materials.getByRole('button', { name: 'paper.pdf', exact: true })).toHaveCount(0);
		expect(await readFile(join(directory, 'paper.pdf'), 'utf8')).toBe(files[0].content);
	} finally {
		await connection.close();
	}
});

test('Sessions Projects sidebar navigation and creation are localized in Chinese', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, restartWorkbench, testWorkspace }, testInfo) => {
	await workbench.quickaccess.runCommand('workbench.action.configureLocale');
	const language = workbench.page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
	await language.fill('简体中文');
	await language.press('Enter');
	({ application, workbench } = await restartWorkbench());
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const sourcePath = join(testWorkspace.directory, '资料.txt');
		const material = 'Project material';
		await writeFile(sourcePath, material);
		for (const name of ['设计调研', '资料整理']) {
			const { project } = await connection.client.request(APP_SERVER_METHODS['project/create'], {
				commandId: randomUUID(), projectId: randomUUID(), name, description: '', scope: 'chat',
				materials: name === '资料整理' ? [{ name: '资料.txt', kind: 'file', path: pathToFileURL(sourcePath).toString(), sizeBytes: Buffer.byteLength(material) }] : [],
			});
			if (name === '资料整理') {
				const { session } = await connection.client.request(APP_SERVER_METHODS['session/create'], {
					commandId: randomUUID(), kind: 'chat', title: '资料整理会话', executionTarget: null, agent: { type: 'default' },
				});
				await connection.client.request(APP_SERVER_METHODS['project/session/link'], {
					commandId: randomUUID(), projectId: project.projectId, expectedRevision: project.revision, sessionId: session.sessionId,
				});
			}
		}
	} finally {
		await connection.close();
	}
	const page = await workbench.openAgentsWindow(target.kind);
	const activity = page.locator('.ash-sessions-activity-content').getByRole('button', { name: '项目', exact: true });
	const chatSidebar = page.locator('[data-part="sidebar"] .ash-chat-navigation-list');
	await expect(chatSidebar).toBeVisible();
	await activity.click();
	const sidebar = page.locator('[data-part="sidebar"]').getByRole('navigation', { name: '项目', exact: true });
	const toolbar = page.getByRole('toolbar', { name: '项目操作', exact: true });
	const editor = page.locator('[data-part="editor"] .ash-projects');
	const rows = sidebar.locator('[data-project-id] > .ash-sessions-list-section-heading > button');
	const first = rows.first();
	const second = rows.last();
	await expect(rows).toHaveCount(2);
	await expect(editor.getByRole('heading', { name: '未选择项目', exact: true })).toBeVisible();
	await expect(editor.locator('.ash-projects-view [data-project-id] .ash-sessions-list-section-toggle')).toHaveCount(0);
	await expect(chatSidebar).toBeHidden();
	const sidebarBounds = (await sidebar.boundingBox())!;
	const editorBounds = (await editor.boundingBox())!;
	expect(sidebarBounds.x + sidebarBounds.width).toBeLessThanOrEqual(editorBounds.x + 1);
	await first.focus();
	await first.press('ArrowDown');
	await expect(second).toBeFocused();
	await second.hover();
	const hoveredRow = second.locator('xpath=ancestor::*[@role="treeitem"][1]');
	await expect(hoveredRow).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	await expect(second).toHaveCSS('outline-style', 'solid');
	await expect(second).toHaveCSS('outline-offset', '-1px');
	await expect(second).toHaveCSS('border-radius', await hoveredRow.evaluate(row => getComputedStyle(row).borderRadius));
	expect(await second.boundingBox()).toEqual(await hoveredRow.boundingBox());
	await page.screenshot({ path: testInfo.outputPath('project-row-focus.png') });
	await second.press('Enter');
	await expect(second).toHaveAttribute('aria-current', 'true');
	await expect(second).toBeFocused();
	await expect(editor).toHaveAccessibleName((await second.textContent())!);
	await second.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/按 Enter 打开详情并切换展开状态/);
	await page.keyboard.press('Escape');
	await expect(second).toBeFocused();
	await second.press('ArrowUp');
	await first.press('Enter');
	await expect(first).toHaveAttribute('aria-current', 'true');
	await expect(second).not.toHaveAttribute('aria-current', 'true');
	const selected = (await first.textContent())!;
	await expect(editor).toHaveAccessibleName(selected);
	const globalSearch = page.locator('.ash-sessions-titlebar').getByRole('button', { name: '全局搜索', exact: true });
	await globalSearch.click();
	const search = page.locator('.ash-sessions-search-dialog');
	await search.getByRole('combobox').fill('资料整理');
	await expect(search.getByRole('option', { name: /^资料整理(?:\s|$)/u })).toBeVisible();
	await search.getByRole('combobox').press('Escape');
	await expect(globalSearch).toBeFocused();
	await expect(editor).toHaveAccessibleName(selected);
	await expect(rows).toHaveCount(2);
	const project = sidebar.getByRole('button', { name: '资料整理', exact: true });
	await project.press('ArrowLeft');
	await expect(project).toHaveAttribute('aria-expanded', 'false');
	await project.hover();
	await expect(project.locator('.ash-sessions-list-project-chevron')).toHaveCSS('visibility', 'visible');
	await project.click();
	await expect(project).toHaveAttribute('aria-expanded', 'true');
	await expect(project).toHaveAttribute('aria-current', 'true');
	const conversation = sidebar.getByRole('button', { name: '资料整理会话', exact: true });
	await expect(conversation).toBeVisible();
	await project.press('ArrowRight');
	await expect(conversation).toBeFocused();
	await conversation.press('ArrowLeft');
	await expect(project).toBeFocused();
	await editor.getByRole('tab', { name: '来源', exact: true }).click();
	await expect(editor.getByText('资料.txt', { exact: true })).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('projects-sidebar-chinese.png') });
	const modes = page.locator('.ash-window-mode-control');
	await modes.getByRole('button', { name: '代码', exact: true }).click();
	await expect(sidebar).toBeHidden();
	await expect(activity).toBeHidden();
	await modes.getByRole('button', { name: '聊天 / Agents', exact: true }).click();
	await expect(chatSidebar).toBeVisible();
	await expect(sidebar).toBeHidden();
	const chatProject = chatSidebar.getByRole('button', { name: '资料整理', exact: true });
	await expect(chatProject).toHaveAttribute('aria-expanded', 'true');
	await expect(chatSidebar.getByRole('button', { name: '资料整理会话', exact: true })).toBeVisible();
	await chatProject.press('ArrowLeft');
	await activity.click();
	await expect(project).toHaveAttribute('aria-expanded', 'false');
	await expect(conversation).toHaveCount(0);
	await sidebar.getByRole('button', { name: selected, exact: true }).click();
	await expect(editor).toHaveAccessibleName(selected);
	const commands = new QuickAccess(page);
	await commands.runCommand('sessions.toggleArchivedProjects');
	await expect(sidebar.getByRole('heading', { name: '已归档', exact: true })).toBeFocused();
	await expect(editor).toHaveAccessibleName(selected);
	await commands.runCommand('sessions.toggleArchivedProjects');
	await expect(rows).toHaveCount(2);
	await activity.click();
	await expect(editor.getByRole('heading', { name: '未选择项目', exact: true })).toBeVisible();
	await toolbar.getByRole('button', { name: '创建项目', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: '创建项目' });
	const projectName = dialog.getByRole('textbox', { name: '你正在做什么？' });
	await expect(projectName).toBeFocused();
	await expect(dialog.getByRole('textbox', { name: '指令' })).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('projects-chinese.png') });
	await projectName.fill('新项目');
	await dialog.getByRole('button', { name: '创建', exact: true }).click();
	await expect(dialog).toHaveCount(0);
	const emptyProject = sidebar.getByRole('button', { name: '新项目', exact: true });
	await emptyProject.hover();
	await expect(emptyProject.locator('[data-ash-icon-id="projects"]')).toHaveCSS('visibility', 'visible');
	await expect(emptyProject).not.toHaveAttribute('aria-expanded');
	await emptyProject.press('Enter');
	await expect(editor).toHaveAccessibleName('新项目');
});

for (const locale of ['en', 'zh-CN']) {
	test(`Sessions Projects merges a stale draft with saved materials and resolves text conflicts in ${locale}`, { tag: ['@electron-app-server'] }, async ({ application, target, workbench, restartWorkbench, webAppServer, testWorkspace }, testInfo) => {
		test.setTimeout(120_000);
		if (locale === 'zh-CN') {
			await workbench.quickaccess.runCommand('workbench.action.configureLocale');
			const language = workbench.page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
			await language.fill('简体中文');
			await language.press('Enter');
			({ application, workbench } = await restartWorkbench());
		}
		if (!('windows' in application)) { throw new Error('Expected Electron application'); }
		const copy = locale === 'zh-CN'
			? { projects: '项目', edit: '项目设置', name: '你正在做什么？', save: '保存更改', reload: '重载并合并', folder: '使用文件夹', saved: '使用已保存的值', draft: '保留草稿' }
			: { projects: 'Projects', edit: 'Project settings', name: 'What are you working on?', save: 'Save changes', reload: 'Reload and merge', folder: 'Use a folder', saved: 'Use saved value', draft: 'Keep draft' };
		const connection = await connectProfile(application, webAppServer, testWorkspace.directory, workbench.page);
		const original = await application.evaluateHandle(({ dialog }) => dialog.showOpenDialog);
		try {
			const directory = await realpath(testWorkspace.directory);
			const { client } = connection;
			const projectId = randomUUID();
			const material = (name: string) => ({ name, kind: 'file' as const, path: pathToFileURL(join(testWorkspace.directory, name)).toString(), sizeBytes: 0 });
			const retained = material('retained.txt');
			const removed = material('removed.txt');
			const added = material('from-other-window.txt');
			const created = (await client.request(APP_SERVER_METHODS['project/create'], { commandId: randomUUID(), projectId, name: 'Original project', description: 'Original goals', materials: [retained, removed] })).project;
			const page = await workbench.openAgentsWindow(target.kind);
			await page.locator('.ash-sessions-activity-content').getByRole('button', { name: copy.projects, exact: true }).click();
			const row = page.locator('.ash-projects-view [data-project-id]').filter({ has: page.getByRole('button', { name: 'Original project', exact: true }) });
			await row.hover();
			await row.locator('[data-action-id="sessions.list.more"] button').click();
			await page.getByRole('menuitem', { name: copy.edit, exact: true }).click();
			const dialog = page.getByRole('dialog', { name: copy.edit });
			const name = dialog.getByRole('textbox', { name: copy.name });
			const goals = new Editor(dialog);
			await name.fill('My draft name');
			await application.evaluate(({ dialog }, directory) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] }); }, directory);
			await dialog.getByRole('button', { name: copy.folder, exact: true }).click();
			await expect(dialog.locator('.ash-projects-folder-choice button')).toHaveText(directory.split('/').at(-1)!);
			const remote = (await client.request(APP_SERVER_METHODS['project/details/update'], { commandId: randomUUID(), projectId, expectedRevision: created.revision, name: created.name, description: 'Goals from another window', materials: [retained, added] })).project;
			await dialog.getByRole('button', { name: copy.save }).click();
			await expect(dialog.getByRole('button', { name: copy.reload })).toBeFocused();
			await expect(name).toHaveValue('My draft name');
			await dialog.getByRole('button', { name: copy.reload }).press('Enter');
			await goals.waitForEditorContents(contents => contents === remote.description);
			await expect(name).toHaveValue('My draft name');
			await expect(dialog.getByRole('combobox')).toHaveCount(0);
			await goals.input.press('ControlOrMeta+a');
			await page.keyboard.insertText('My draft goals');
			const newer = (await client.request(APP_SERVER_METHODS['project/details/update'], { commandId: randomUUID(), projectId, expectedRevision: remote.revision, name: 'Name from another window', description: 'Newer saved goals', materials: remote.materials })).project;
			await dialog.getByRole('button', { name: copy.save }).click();
			await dialog.getByRole('button', { name: copy.reload }).click();
			const choices = dialog.getByRole('combobox');
			await expect(choices).toHaveCount(2);
			await expect(choices.first()).toBeFocused();
			await expect(dialog.getByRole('button', { name: copy.save })).toBeDisabled();
			await choices.first().selectOption({ label: copy.saved });
			await goals.input.press('ControlOrMeta+a');
			await page.keyboard.insertText('My revised draft goals');
			await choices.last().selectOption({ label: copy.saved });
			await choices.last().selectOption({ label: copy.draft });
			await expect(name).toHaveValue(newer.name);
			await goals.waitForEditorContents(contents => contents === 'My revised draft goals');
			await page.screenshot({ path: testInfo.outputPath(`projects-conflict-${locale}.png`) });
			await dialog.getByRole('button', { name: copy.save }).click();
			await expect(dialog).toHaveCount(0);
			const saved = (await client.request(APP_SERVER_METHODS['project/read'], { projectId })).project;
			expect({ name: saved.name, description: saved.description }).toEqual({ name: newer.name, description: 'My revised draft goals' });
			expect(saved.materials).toEqual([...remote.materials, { name: directory.split('/').at(-1), kind: 'folder', path: pathToFileURL(directory).toString() }]);
		} finally {
			await application.evaluate(({ dialog }, original) => { dialog.showOpenDialog = original; }, original);
			await original.dispose();
			await connection.close();
		}
	});
}
