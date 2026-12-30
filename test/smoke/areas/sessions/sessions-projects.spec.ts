import { access, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { Locator, Page } from '@playwright/test';
import type { PlaywrightApplication } from '../../../automation/playwrightDriver.js';
import type { BaseWindow, OpenDialogOptions } from 'electron';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { StorageScope } from '../../../../src/ash/platform/storage/common/storage.js';
import { readStorageEntries } from '../../../automation/storage.js';
import { DEVELOPMENT_DIR_PERMISSIONS, RESTRICTED_DIR_PERMISSIONS } from '../../../../src/ash/platform/workspace/common/workspaceTrust.js';
import { bindCodeProjectRemoval, connectProfile, pinSidebarProject } from './sessionProfileFixture.js';
import { chooseFixtureModel } from './chatModelPicker.js';
import { expect, test } from '../../../automation/test.js';
import { Editor } from '../../../automation/editor.js';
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

test('sidebar project menus share actions and retain appearance across window reopen', { tag: ['@electron-app-server'] }, async ({ application, target, testWorkspace, workbench }, testInfo) => {
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = connection;
		const create = async (name: string, scope: 'chat' | 'code') => (await client.request(APP_SERVER_METHODS['project/create'], {
			commandId: randomUUID(), projectId: randomUUID(), name, description: '', materials: [], scope,
		})).project;
		const chat = await create('Chat appearance fixture', 'chat');
		const code = await create('Code appearance fixture', 'code');
		const removeProject = await bindCodeProjectRemoval(application, code.projectId);
		const read = async (projectId: string) => (await client.request(APP_SERVER_METHODS['project/read'], { projectId })).project;
		let page = await workbench.openAgentsWindow(target.kind);
		const header = (name: string) => page.locator('.ash-sessions-list:visible').getByRole('button', { name, exact: true });
		const expectChatProjectMenu = () => expect(page.getByRole('menu').getByRole('menuitem').locator('.ash-button-label')).toHaveText(['Open project', 'Unpin', 'Rename', 'Edit', 'Archive', 'Delete']);
		const expectCodeProjectMenu = async () => {
			const menu = page.getByRole('menu');
			await expect(menu.getByRole('menuitem').locator('.ash-button-label')).toHaveText(['Unpin', 'Rename', 'Edit', 'Manage Bots', 'Archive', 'Delete']);
			await expect(menu.locator('.ash-menu-action-icon')).toHaveCount(0);
			await expect(menu.locator('.ash-menu-keybinding')).toHaveText(['P', 'R', 'E', 'B', 'A', process.platform === 'darwin' ? '⌫' : 'Delete']);
		};
		const projectRow = (id: string) => page.locator(`.ash-sessions-list:visible [data-project-id="${id}"]`);
		const more = (id: string) => projectRow(id).getByRole('button', { name: 'More project actions', exact: true });
		const unpin = async (id: string, name: string) => {
			await header(name).press('Shift+F10');
			await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click();
			await expect(projectRow(id)).toHaveCount(0);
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
		const capture = async (element: Locator, file: string) => {
			const { x, y, width, height } = (await element.boundingBox())!;
			await page.screenshot({ path: testInfo.outputPath(file), clip: { x: x - 24, y: y - 24, width: width + 48, height: height + 48 } });
		};
		const rename = async (id: string, from: string, to: string) => {
			const input = projectRow(id).getByRole('textbox', { name: 'Project name', exact: true });
			await header(from).press('Shift+F10');
			await page.keyboard.press('r');
			await expect(input).toBeFocused();
			await expect(input).toHaveValue(from);
			await input.fill('  ');
			await input.press('Enter');
			await expect(input).toHaveAttribute('aria-invalid', 'true');
			await input.press('Escape');
			await expect(input).toHaveCount(0);
			await expect(header(from)).toBeFocused();
			await header(from).click({ button: 'right' });
			await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
			await input.fill('  ' + to + '  ');
			await input.press('Enter');
			await expect(header(to)).toBeVisible();
			await expect.poll(async () => (await read(id)).name).toBe(to);
		};
		const chatSettings = () => page.getByRole('dialog', { name: 'Edit', exact: true });
		const save = async (dialog: Locator) => {
			await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
			await expect(dialog).toHaveCount(0);
		};
		const expectChatColor = () => expect(projectRow(chat.projectId).locator('.ash-sessions-list-appearance-icon')).toHaveAttribute('style', /color: var\(--ash-terminal-ansiRed\)/);

		await pinSidebarProject(page, chat.projectId);
		await header(chat.name).click({ button: 'right' });
		await expectChatProjectMenu();
		const chatMenu = page.getByRole('menu');
		await expect(chatMenu.locator('.ash-menu-keybinding')).toHaveText(['P', 'R', 'E', 'A', process.platform === 'darwin' ? '⌫' : 'Delete']);
		await expect(chatMenu.locator('.ash-menu-action-icon')).toHaveCount(0);
		await capture(chatMenu, 'chat-project-menu.png');
		await page.keyboard.press('Escape');
		await header(chat.name).hover();
		await more(chat.projectId).click();
		await expectChatProjectMenu();
		await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
		const memoryButton = chatSettings().getByRole('button', { name: 'Project memory', exact: true });
		await expect(memoryButton).toBeVisible();
		await capture(chatSettings(), 'chat-project-edit.png');
		await setAppearance(chatSettings(), 'chat', 'Red');
		await save(chatSettings());
		await expect(projectRow(chat.projectId).locator('[data-ash-icon-id="chat"]')).toHaveCount(1);
		await expect.poll(async () => (await read(chat.projectId)).color).toBe('terminal.ansiRed');
		await expectChatColor();
		await rename(chat.projectId, chat.name, 'Renamed Chat project');

		page = await workbench.reopenAgentsWindow(application, page);
		await expect(projectRow(chat.projectId)).toHaveAttribute('data-parent-section', 'pinned');
		await unpin(chat.projectId, 'Renamed Chat project');
		await pinSidebarProject(page, chat.projectId);
		await expect(projectRow(chat.projectId).locator('[data-ash-icon-id="chat"]')).toHaveCount(1);
		await expectChatColor();
		await header('Renamed Chat project').press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Edit', exact: true }).press('Enter');
		await setAppearance(chatSettings(), 'projects');
		await save(chatSettings());
		await expect.poll(async () => (await read(chat.projectId)).icon).toBeUndefined();
		await expect(projectRow(chat.projectId).locator('[data-ash-icon-id="projects"]')).toBeVisible();
		await expectChatColor();
		expect((await read(chat.projectId)).color).toBe('terminal.ansiRed');

		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await pinSidebarProject(page, code.projectId);
		await expect(header(code.name)).not.toHaveAttribute('aria-expanded');
		await header(code.name).click({ button: 'right' });
		await expectCodeProjectMenu();
		await capture(page.getByRole('menu'), 'code-project-menu.png');
		await page.keyboard.press('Escape');
		await header(code.name).press('Tab');
		await expect(projectRow(code.projectId).getByRole('button', { name: 'Unpin project', exact: true })).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(more(code.projectId)).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(projectRow(code.projectId).getByRole('button', { name: 'New session in this project', exact: true })).toBeFocused();
		await more(code.projectId).press('Enter');
		await expectCodeProjectMenu();
		await page.getByRole('menuitem', { name: 'Edit', exact: true }).press('Enter');
		const edit = page.getByRole('dialog', { name: 'Edit', exact: true });
		const name = edit.getByRole('textbox', { name: 'What are you working on?', exact: true });
		await expect(name).toHaveValue(code.name);
		await setAppearance(edit, 'chat');
		await save(edit);
		await rename(code.projectId, code.name, 'Renamed Code project');
		const renamed = header('Renamed Code project');
		await expect(renamed).toBeVisible();
		await expect(renamed.locator('[data-ash-icon-id="chat"]')).toHaveCount(1);
		expect((await read(code.projectId)).icon).toBe('chat');
		const createSession = async (title: string) => (await client.request(APP_SERVER_METHODS['session/create'], {
			commandId: randomUUID(), access: 'workspace', title, agent: { type: 'default' }, executionTarget: { type: 'local', root: testWorkspace.directory },
		})).session.sessionId;
		const members = [await createSession('First project conversation'), await createSession('Second project conversation')];
		const outside = await createSession('Unrelated conversation');
		for (const sessionId of members) {
			const project = await read(code.projectId);
			await client.request(APP_SERVER_METHODS['project/session/link'], {
				commandId: randomUUID(), projectId: project.projectId, expectedRevision: project.revision, sessionId,
			});
		}
		for (const sessionId of members) {
			await expect(page.locator(`[data-item="session:${sessionId}"][data-parent-project-id="${code.projectId}"]`)).toHaveAttribute('data-parent-section', `project:${code.projectId}`);
		}
		await unpin(code.projectId, 'Renamed Code project');
		expect((await read(code.projectId)).sessionIds.toSorted()).toEqual(members.toSorted());
		for (const sessionId of members) {
			const row = page.locator(`[data-item="session:${sessionId}"][data-parent-section="recent"]`);
			await row.locator('button.ash-sessions-list-item').press('Shift+F10');
			await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
			await expect(page.locator(`[data-item="session:${sessionId}"][data-parent-section="pinned"]`)).toBeVisible();
		}
		await pinSidebarProject(page, code.projectId);
		await expect(renamed).not.toHaveAttribute('aria-expanded');
		await renamed.focus();
		await removeProject(page);
		const confirmation = page.getByRole('dialog').filter({ hasText: 'Remove project "Renamed Code project"?' });
		await expect(confirmation).toContainText('The project will be permanently removed. Its chats and Code sessions will be archived.');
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

async function readWorkingSets(application: PlaywrightApplication, page: Page): Promise<{ sessionResource: string; }[]> {
	const entries = await readStorageEntries(application, page, { scope: StorageScope.WORKSPACE, id: 'sessions' });
	return JSON.parse(entries['sessions.singlePane.layoutState']?.value ?? '[]');
}

test('Code project details restore each project after Desktop relaunch', { tag: ['@electron-app-server'] }, async ({ application, target, testWorkspace, workbench, reloadWorkbench }) => {
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	const compiler = randomUUID();
	const other = randomUUID();
	try {
		for (const [projectId, name] of [[compiler, 'Compiler'], [other, 'Workbench']] as const) {
			await connection.client.request(APP_SERVER_METHODS['project/create'], {
				commandId: randomUUID(), projectId, name, description: name + ' instructions', scope: 'code', materials: [],
			});
		}
	} finally { await connection.close(); }

	let page = await workbench.openAgentsWindow(target.kind, 'code');
	const dock = () => page.locator('.ash-editor-docked-auxiliarybar.ash-desktop-auxiliarybar');
	const toggle = () => page.locator('[data-action-id="sessions.projects.toggleDetails"]');
	const open = async (name: string) => {
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		await page.locator('.ash-projects-view').getByRole('button', { name, exact: true }).click();
		await expect(toggle()).toBeVisible();
	};
	await open('Compiler');
	await dock().getByRole('button', { name: 'Kanban view' }).click();
	await dock().getByRole('tab', { name: 'Context' }).click();
	await expect(dock()).toContainText('Compiler instructions');
	await toggle().click();
	await expect(dock()).toBeHidden();
	await open('Workbench');
	await expect(dock().getByRole('button', { name: 'List view', pressed: true })).toBeVisible();

	({ application, workbench } = await reloadWorkbench('quit'));
	page = await workbench.openAgentsWindow(target.kind, 'code');
	const layouts = await readWorkingSets(application, page);
	expect(layouts.some(entry => entry.sessionResource === `project:code:${other}`)).toBe(false);
	expect(layouts.find(entry => entry.sessionResource === `project:code:${compiler}`)).toEqual({
		sessionResource: `project:code:${compiler}`, partVisibility: { editor: true, auxiliarybar: false },
		views: { auxiliarybar: 'workbench.sessions.auxiliaryBar.projectContext', 'workbench.sessions.auxiliaryBar.projectThreads': 'board' },
	});
	await open('Compiler');
	await expect(dock()).toBeHidden();
	await toggle().click();
	await expect(dock().getByRole('tab', { name: 'Context', selected: true })).toBeVisible();
	await expect(dock()).toContainText('Compiler instructions');
	await dock().getByRole('tab', { name: 'Threads' }).click();
	await expect(dock().getByRole('button', { name: 'Kanban view', pressed: true })).toBeVisible();
	await open('Workbench');
	await expect(dock().getByRole('tab', { name: 'Threads', selected: true })).toBeVisible();
	await expect(dock().getByRole('button', { name: 'List view', pressed: true })).toBeVisible();
});

test('switching modes preserves local projects and conversations with mode-specific actions', { tag: ['@electron-app-server'] }, async ({ application, target, testWorkspace, workbench }, testInfo) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	await application.evaluate(({ app }, directory) => app.setPath('documents', directory), testWorkspace.directory);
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
			commandId: randomUUID(), access: 'profile', title: 'Organize this chat', agent: { type: 'default' }, executionTarget: null,
		});
		const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
			commandId: randomUUID(), access: 'workspace', title, agent: { type: 'default' }, executionTarget: { type: 'local', root: testWorkspace.directory },
		});
		const { session: previous } = await client.request(APP_SERVER_METHODS['session/create'], {
			commandId: randomUUID(), access: 'workspace', title: 'Previous workspace conversation', agent: { type: 'default' },
			executionTarget: { type: 'local', root: testWorkspace.directory },
		});
		await client.request(APP_SERVER_METHODS['project/session/link'], {
			commandId: randomUUID(), projectId: codeWorkspace.projectId, expectedRevision: codeWorkspace.revision, sessionId: session.sessionId,
		});
		const members = async (projectId: string) => (await client.request(APP_SERVER_METHODS['project/read'], { projectId })).project.sessionIds;
		const page = await workbench.openAgentsWindow(target.kind);
		const activity = page.getByRole('toolbar', { name: /^Navigation\b/ });
		const mode = page.locator('.ash-window-mode-control');
		const listActions = page.locator('[data-part="sidebar"] .ash-sessions-list:visible')
			.getByRole('toolbar', { name: /^(Chat|Sessions) List Actions$/ });
		const createProjectAction = page.getByRole('menuitem', { name: 'Create project', exact: true });
		const moreSessionsActions = listActions.getByRole('button', { name: 'Group and sort', exact: true });
		const grouping = async (selected: string, next: string) => {
			await moreSessionsActions.press('Enter');
			await page.getByRole('menuitem', { name: `Group by ${selected}`, exact: true }).press('ArrowRight');
			await expect(page.getByRole('menuitemradio', { name: selected, exact: true, checked: true })).toBeVisible();
			await page.getByRole('menuitemradio', { name: next, exact: true }).press('Enter');
			await expect(moreSessionsActions).toBeFocused();
		};
		const captureMenu = async (mode: string) => {
			const menu = page.getByRole('menu');
			await expect(menu).toBeFocused();
			const box = (await menu.boundingBox())!;
			await page.screenshot({
				path: testInfo.outputPath(mode + '-menu.png'), clip: {
					x: Math.max(0, box.x - 24), y: Math.max(0, box.y - 24), width: box.width + 48, height: box.height + 48,
				}
			});
		};
		const expectConversationMenu = async (mode: 'chat' | 'code', windowAction: string, pin = 'Pin') => {
			const items = page.getByRole('menu').getByRole('menuitem');
			await expect(page.getByRole('menu').locator('.ash-menu-action-icon')).toHaveCount(0);
			await expect(items.last()).toHaveAccessibleName('Delete');
			await expect(items.last()).toHaveAttribute('aria-keyshortcuts', process.platform === 'darwin' ? 'Backspace' : 'Delete');
			await expect(page.getByRole('menuitem', { name: pin, exact: true })).toHaveAttribute('aria-keyshortcuts', 'P');
			for (const name of [pin, 'Rename', 'Move to group', 'Change project', 'Remove from project', 'Archive', 'Delete']) {
				await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
			}
			await expect(page.getByRole('menuitem', { name: 'Compare Agents…', exact: true })).toHaveCount(mode === 'code' ? 1 : 0);
			await expect(page.getByRole('menuitem', { name: 'Show Session Recap', exact: true })).toHaveCount(0);
			await expect(items.first()).toHaveAccessibleName(windowAction);
			await expect(page.getByRole('menuitem', { name: 'Continue in Code', exact: true })).toHaveCount(0);
			await expect(page.getByRole('menuitem', { name: 'Share chat', exact: true })).toHaveCount(0);
		};
		await expect(activity.locator('[data-action-id="sessions.open.projects"]')).toBeVisible();
		await expect(activity.locator('[data-action-id="sessions.open.artifacts"]')).toBeVisible();
		const chat = page.locator('.ash-chat-navigation-list');
		const projects = chat.locator('[data-project-id]');
		await expect(projects).toHaveCount(0);
		await pinSidebarProject(page, first.projectId);
		await pinSidebarProject(page, second.projectId);
		await chat.locator('[data-section="recent"]').hover();
		await expect(listActions).toHaveCSS('opacity', '1');
		await moreSessionsActions.click();
		await expect(createProjectAction).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(moreSessionsActions).toBeVisible();
		const row = chat.locator('[data-parent-section="recent"]').getByRole('button', { name: chatSession.title, exact: true });
		const firstProject = chat.getByRole('button', { name: first.name, exact: true });
		const secondProject = chat.getByRole('button', { name: second.name, exact: true });
		await expect(firstProject).toBeVisible();
		await expect(chat.locator('[data-parent-section="recent"]').getByRole('button', { name: chatSession.title, exact: true })).toBeVisible();
		await expect(chat.getByText('No Project', { exact: true })).toHaveCount(0);
		await firstProject.press('ArrowRight');
		await expect(firstProject).not.toHaveAttribute('aria-expanded');
		await expect(firstProject.locator('.ash-sessions-list-section-chevron')).toBeHidden();
		await expect(chat.getByRole('button', { name: codeWorkspace.name, exact: true })).toHaveCount(0);
		await expect(chat.getByRole('button', { name: title, exact: true })).toHaveCount(0);
		await expect(chat.getByRole('button', { name: previous.title, exact: true })).toHaveCount(0);
		await expect(page.locator('.ash-projects-view').getByRole('button', { name: codeWorkspace.name, exact: true })).toHaveCount(0);
		await row.dragTo(firstProject);
		await expect.poll(() => members(first.projectId)).toEqual([chatSession.sessionId]);
		await expect(firstProject).toHaveAttribute('aria-expanded', 'false');
		const projectRow = chat.locator(`[data-parent-project="project:${first.projectId}"]`)
			.getByRole('button', { name: chatSession.title, exact: true });
		await firstProject.press('ArrowRight');
		await expect(firstProject).toHaveAttribute('aria-expanded', 'true');
		await expect(firstProject.locator('.ash-sessions-list-section-chevron')).toBeVisible();
		await firstProject.press('ArrowLeft');
		await expect(firstProject).toHaveAttribute('aria-expanded', 'false');
		await expect(projectRow).toBeHidden();
		await firstProject.press('ArrowRight');
		await expect(projectRow).toBeVisible();
		await projectRow.click({ button: 'right' });
		await expectConversationMenu('chat', 'Open in new window');
		await captureMenu('chat');
		await page.keyboard.press('Escape');
		await projectRow.click();
		await expect(projectRow).toHaveAttribute('aria-current', 'page');
		await projectRow.press('Shift+F10');
		await expectConversationMenu('chat', 'Move to new window');
		await page.keyboard.press('Escape');
		await expect(projectRow).toBeFocused();
		await projectRow.press('Shift+F10');
		await page.keyboard.press('p');
		const pinned = chat.locator('[data-parent-section="pinned"]').getByRole('button', { name: chatSession.title, exact: true });
		await expect(pinned).toBeVisible();
		await expect(projectRow).toBeHidden();
		await pinned.press('Shift+F10');
		await expectConversationMenu('chat', 'Move to new window', 'Unpin');
		await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click();
		await expect(chat.locator('[data-parent-section="pinned"]').getByRole('button', { name: chatSession.title, exact: true })).toHaveCount(0);
		await projectRow.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Change project', exact: true }).press('ArrowRight');
		const destinations = page.getByRole('menu', { name: 'Change project', exact: true });
		await expect(destinations.getByRole('menuitem', { name: first.name, exact: true })).toHaveCount(0);
		await expect(destinations.getByRole('menuitem', { name: codeWorkspace.name, exact: true })).toHaveCount(0);
		await destinations.getByRole('menuitem', { name: second.name, exact: true }).click();
		await expect.poll(() => members(second.projectId)).toEqual([chatSession.sessionId]);
		await expect.poll(() => members(first.projectId)).toEqual([]);
		await expect(firstProject).not.toHaveAttribute('aria-expanded');
		await expect(chat.locator(`[data-parent-project-id="${first.projectId}"]`)).toHaveCount(0);
		await expect(secondProject).toHaveAttribute('aria-expanded', 'false');
		await secondProject.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click();
		await expect(secondProject).toHaveCount(0);
		expect(await members(second.projectId)).toEqual([chatSession.sessionId]);
		await grouping('Projects & groups', 'None');
		await expect(projects).toHaveCount(1);
		await expect(createProjectAction).toHaveCount(0);
		await expect(chat.locator('[data-parent-section="recent"]').getByRole('button', { name: chatSession.title, exact: true })).toBeVisible();
		await expect(row).toHaveCount(1);

		const codeMode = mode.getByRole('button', { name: 'Code', exact: true });
		await codeMode.click();
		await expect(chat).toBeHidden();
		await expect(activity.locator('[data-action-id="sessions.open.projects"]')).toBeVisible();
		await expect(activity.locator('[data-action-id="sessions.open.artifacts"]')).toHaveCount(0);
		await expect(activity.locator('[data-action-id="sessions.newSession"]')).toBeVisible();
		const code = page.locator('.ash-sessions-list[data-mode="code"]');
		const codeProject = code.getByRole('button', { name: codeWorkspace.name, exact: true });
		const codeRow = code.locator(`[data-item="session:${session.sessionId}"]`);
		const conversation = codeRow.locator(':scope > button.ash-sessions-list-item');
		await expect(codeRow).toHaveAttribute('data-parent-section', 'recent');
		await expect(code.locator(`[data-item="session:${previous.sessionId}"]`)).toBeVisible();
		await expect(code.locator(`[data-item="session:${chatSession.sessionId}"]`)).toHaveCount(0);
		await pinSidebarProject(page, codeWorkspace.projectId);
		await expect(codeRow).toHaveAttribute('data-parent-project-id', codeWorkspace.projectId);
		await grouping('Projects & groups', 'None');
		await expect(codeProject).toBeVisible();
		await codeProject.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click();
		await expect(code.locator('[data-project-id]')).toHaveCount(0);
		await expect(codeRow).toHaveAttribute('data-parent-section', 'recent');
		expect(await members(codeWorkspace.projectId)).toEqual([session.sessionId]);
		await grouping('None', 'Projects & groups');
		await pinSidebarProject(page, codeWorkspace.projectId);
		await mode.getByRole('button', { name: 'Ash', exact: true }).click();
		await expect(projects).toHaveCount(1);
		await grouping('None', 'Projects & groups');
		await pinSidebarProject(page, second.projectId);
		await expect(secondProject).toHaveAttribute('aria-expanded', 'false');
		await codeMode.click();
		await expect(codeRow).toHaveAttribute('data-parent-project-id', codeWorkspace.projectId);
		await expect(code.getByRole('button', { name: second.name, exact: true })).toHaveCount(0);
		await expect(code.locator(`[data-parent-project-id="${second.projectId}"]`)).toHaveCount(0);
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
		await expect(titleBar.locator('.ash-sessions-titlebar-center-left')).toBeHidden();
		await expect(titleBar.locator('.ash-sessions-titlebar-widget').getByRole('button', { name: `More session actions (${title})`, exact: true })).toBeVisible();
		await expect(code).toBeVisible();
		const titleActions = titleBar.locator('.ash-sessions-titlebar-more');
		await titleActions.press('Enter');
		const sessionMenu = page.getByRole('menu');
		await expect(sessionMenu.getByRole('menuitem').first()).toHaveAccessibleName('Move to new window');
		await expect(sessionMenu.getByRole('menuitem', { name: 'Share chat', exact: true })).toBeVisible();
		await expect(sessionMenu.getByRole('menuitem').last()).toHaveAccessibleName('Delete');
		await expect(sessionMenu.getByRole('menuitem', { name: 'Rename', exact: true })).toHaveAttribute('aria-keyshortcuts', 'R');
		await expect(sessionMenu.locator('.ash-menu-leading-slot .ash-menu-action-icon')).toHaveCount(await sessionMenu.getByRole('menuitem').count());
		await sessionMenu.screenshot({ path: testInfo.outputPath('code-title-menu.png') });
		await sessionMenu.getByRole('menuitem', { name: 'Change project', exact: true }).press('ArrowRight');
		const projectMenu = page.getByRole('menu', { name: 'Change project', exact: true });
		await expect(projectMenu.getByRole('menuitem').first()).toBeFocused();
		await expect(projectMenu.locator('.ash-menu-leading-slot')).toHaveCount(0);
		await page.keyboard.press('ArrowLeft');
		await page.keyboard.press('Escape');
		await expect(titleActions).toBeFocused();
		await conversation.click({ button: 'right' });
		await expectConversationMenu('code', 'Move to new window');
		await captureMenu('code');
		const chatMode = mode.getByRole('button', { name: 'Ash', exact: true });
		// Switch without an outside pointer event, so dismissal must come from the sidebar.
		await chatMode.evaluate(button => (button as HTMLButtonElement).click());
		await expect(chat).toBeVisible();
		await expect(page.getByRole('menu')).toHaveCount(0);
		await codeMode.click();
		await conversation.press('Shift+F10');
		await expectConversationMenu('code', 'Move to new window');
		await page.getByRole('menuitem', { name: 'Remove from project', exact: true }).click();
		await expect.poll(() => members(codeWorkspace.projectId)).toEqual([]);
		await expect(codeProject).not.toHaveAttribute('aria-expanded');
		expect(await members(second.projectId)).toEqual([chatSession.sessionId]);
		await expect(codeRow).not.toHaveAttribute('data-parent-project-id');
		await expect(codeRow).toHaveAttribute('data-parent-section', 'recent');
		const previousRow = code.locator(`[data-item="session:${previous.sessionId}"]`);
		await expect(previousRow).toHaveAttribute('data-parent-section', 'recent');
		await conversation.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
		await expect(codeRow).toHaveAttribute('data-parent-section', 'pinned');
		await codeRow.dragTo(code.getByRole('button', { name: 'Ungrouped', exact: true }));
		await expect(codeRow).toHaveAttribute('data-parent-section', 'recent');

		await chatMode.click();
		await secondProject.press('ArrowRight');
		await chat.locator(`[data-parent-project-id="${second.projectId}"]`).getByRole('button', { name: chatSession.title, exact: true }).click();
		await expect(titleActions).toHaveAccessibleName(`More chat actions (${chatSession.title})`);
		await codeMode.click();
		await expect(titleActions).toHaveAccessibleName(`More session actions (${title})`);
		await chatMode.click();
		await expect(titleActions).toHaveAccessibleName(`More chat actions (${chatSession.title})`);
		await expect(titleBar.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
		await titleActions.click();
		const chatMenu = page.getByRole('menu');
		const chatActions = chatMenu.getByRole('menuitem');
		await expect(chatActions.first()).toHaveAccessibleName('Move to new window');
		await expect(chatActions.nth(-4)).toHaveAccessibleName('Fork');
		await expect(chatActions.nth(-3)).toHaveAccessibleName('Share chat');
		await expect(chatActions.nth(-2)).toHaveAccessibleName('Archive');
		await expect(chatActions.last()).toHaveAccessibleName('Delete');
		await expect(chatMenu.getByRole('menuitem', { name: 'Change project', exact: true }).locator('[data-ash-icon-id="projects"]')).toBeVisible();
		await expect(chatMenu.getByRole('menuitem', { name: 'Remove from project', exact: true }).locator('[data-ash-icon-id="projects-remove"]')).toBeVisible();
		await expect(chatMenu.locator('.ash-menu-leading-slot .ash-menu-action-icon')).toHaveCount(await chatActions.count());
		await chatMenu.screenshot({ path: testInfo.outputPath('chat-title-menu.png') });
		await expect(chatMenu.locator('.ash-menu-keybinding')).toHaveText(['O', 'P', 'R', 'F', 'A', process.platform === 'darwin' ? '⌫' : 'Delete']);
		await page.keyboard.press('r');
		await expect(titleBar.getByRole('textbox')).toHaveValue(chatSession.title);
		await page.keyboard.press('Escape');
		await expect(titleActions).toBeFocused();
	} finally {
		await connection.close();
	}
});

test('Sessions Projects opens its chats and continues the same conversation after Desktop relaunch', { tag: ['@electron-app-server'] }, async ({ application, target, testWorkspace, workbench, reloadWorkbench }, testInfo) => {
	test.setTimeout(120_000);
	// Keep the private folders allocated for project chats in this test's workspace.
	const useTestDocuments = async () => {
		if (!('windows' in application)) throw new Error('Project chat persistence requires Electron');
		await application.evaluate(({ app }, directory) => app.setPath('documents', directory), testWorkspace.directory);
	};
	await useTestDocuments();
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
			const { messages, tools } = JSON.parse(body) as {
				messages: { role: string; content: unknown; tool_call_id?: string; }[];
				tools?: { function: { name: string; }; }[];
			};
			const create = messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes('Write about magnets.'))
				&& tools?.some(tool => tool.function.name === 'create_artifact')
				&& !messages.some(message => message.tool_call_id === 'create-magnets');
			const delta = create ? {
				tool_calls: [{
					index: 0, id: 'create-magnets', type: 'function', function: {
						name: 'create_artifact', arguments: JSON.stringify({ kind: 'docs', title: 'Magnets', content: { type: 'document', text: 'Magnets attract iron.' } }),
					},
				}]
			} : { content: reply };
			response.writeHead(200, { 'content-type': 'text/event-stream' }).end(chunk(delta, null) + chunk({}, create ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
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
		const project = (await client.request(APP_SERVER_METHODS['project/create'], {
			commandId: randomUUID(), projectId: randomUUID(), name: 'Magnetism research', description: 'Compare magnetic materials.', materials: [],
		})).project;

		let page = await workbench.openAgentsWindow(target.kind, 'chat');
		const projectsActivity = () => page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item');
		const openProject = async () => {
			await projectsActivity().click();
			const card = page.locator('.ash-projects-view').getByRole('button', { name: project.name, exact: true });
			await expect(card).toBeVisible();
			await card.click();
			await expect(page.locator('.ash-projects')).toHaveAccessibleName(project.name);
		};
		const cards = () => page.locator('.ash-projects-view');
		const sidebar = () => page.locator('[data-part="sidebar"] .ash-chat-navigation-list:visible');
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
		const sendNewChat = async (editor: Editor, text: string) => {
			await send(editor, text);
			await expect(activeChat()).toContainText(reply);
			await expect(page.getByRole('dialog', { name: 'Trust this workspace?', exact: true })).toHaveCount(0);
		};
		const prompts = ['Compare magnetic models', 'Organize experiment data'];
		const threadIds: string[] = [];
		const roots = new Set<string>();
		await pinSidebarProject(page, project.projectId);
		await openProject();
		await expect(composer().getByRole('textbox', { name: 'New chat in project', exact: true })).toBeEditable();
		await expect(cards()).toBeHidden();
		for (const prompt of prompts) {
			await chooseFixtureModel(page, composer(), model.model);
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
			await sendNewChat(input, prompt);
			if (prompt === prompts[0]) expect(receivedImage).toBe(true);
			const threadId = (await activeChat().getAttribute('data-thread-id'))!;
			threadIds.push(threadId);
			const { sessions } = await client.request(APP_SERVER_METHODS['session/list'], {});
			const session = sessions.find(session => session.threads.some(thread => thread.threadId === threadId));
			expect(session).toBeDefined();
			expect(session?.access).toBe('profile');
			const folder = session?.executionTarget;
			if (folder?.type !== 'local') throw new Error('Expected a private local chat folder');
			expect(dirname(dirname(folder.root))).toBe(await realpath(join(testWorkspace.directory, 'Ash')));
			expect(basename(dirname(folder.root))).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
			expect(basename(folder.root)).toBe(prompt.toLowerCase().replaceAll(' ', '-'));
			await expect(activeChat().locator('.ash-session-workspace-status')).toHaveText(project.name);
			roots.add(folder.root);
			await projectsActivity().click();
			await expandProject();
			await expect(sidebarChats()).toHaveText(prompts.slice(0, threadIds.length).reverse());
			if (prompt === prompts[0]) await cards().getByRole('button', { name: project.name, exact: true }).click();
		}
		expect(new Set(threadIds).size).toBe(2);
		expect(roots.size).toBe(2);
		await expect(sidebarChats().first()).toHaveAccessibleName(`${prompts[1]}. Ready for review`);
		await sidebarChats().first().focus();
		await page.keyboard.press('ArrowDown');
		await expect(sidebarChats().last()).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(activeChat()).toHaveAttribute('data-thread-id', threadIds[0]);
		await expect(cards()).toBeHidden();
		const titleBar = page.locator('.ash-sessions-titlebar');
		await expect(titleBar.locator('.ash-sessions-titlebar-center-left')).toBeHidden();
		await expect(titleBar.getByRole('button', { name: `More chat actions (${prompts[0]})`, exact: true })).toBeVisible();
		await projectsActivity().click();
		await expect(projectName()).toHaveAttribute('aria-expanded', 'true');
		await expect(cards().locator('.ash-chat-navigation-item')).toHaveCount(0);
		await projectName().press('ArrowLeft');
		await expect(projectName()).toHaveAttribute('aria-expanded', 'false');
		await expect(sidebarChats()).toHaveCount(0);
		await projectName().press('ArrowRight');
		await expect(projectName()).toHaveAttribute('aria-expanded', 'true');
		await expect(sidebarChats()).toHaveText([...prompts].reverse());
		await projectName().press('ArrowRight');
		await expect(sidebarChats().first()).toBeFocused();
		await page.keyboard.press('ArrowLeft');
		await expect(projectName()).toBeFocused();
		await sidebarChats().first().press('Enter');
		await expect(activeChat()).toHaveAttribute('data-thread-id', threadIds[1]);
		await expect(cards()).toBeHidden();
		await projectsActivity().click();
		const projectCard = cards().getByRole('button', { name: project.name, exact: true });
		await projectCard.press('Enter');
		await page.locator('.ash-sessions-titlebar-center-left').getByRole('button', { name: 'Projects', exact: true }).click();
		await expect(projectCard).toBeFocused();
		await connection.close();
		connection = undefined;

		({ application, workbench } = await reloadWorkbench('quit'));
		await useTestDocuments();
		page = await workbench.openAgentsWindow(target.kind, 'chat');
		await projectsActivity().click();
		await expect(projectName()).toHaveAttribute('aria-expanded', 'true');
		await expect(sidebarChats()).toHaveText([...prompts].reverse());
		await page.screenshot({ path: testInfo.outputPath('project-chats-restored.png') });
		await sidebarChats().and(page.getByRole('button', { name: prompts[0] })).click();
		await expect(activeChat()).toHaveAttribute('data-thread-id', threadIds[0]);
		await expect(activeChat()).toContainText(prompts[0]);
		await send(new Editor(activeChat()), 'Continue the first project conversation.');
		await expect(activeChat().getByText(reply, { exact: true })).toHaveCount(2);
		await expect(activeChat()).toHaveAttribute('data-thread-id', threadIds[0]);
		await projectsActivity().click();
		await projectName().hover();
		await page.screenshot({ path: testInfo.outputPath('sidebar-project-chats-restored.png') });

		await openProject();
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		await expandProject();
		const card = page.locator('.ash-projects-view [data-project-id]').filter({ has: page.getByRole('button', { name: project.name, exact: true }) });
		await card.hover();
		await expect(card.getByRole('button', { name: 'Unpin project', exact: true })).toBeVisible();
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true }).click();
		const chatSidebar = page.locator('.ash-chat-navigation-list:visible');
		const pinnedProject = chatSidebar.locator('.ash-chat-navigation-project[data-parent-section="pinned"]');
		await expect(pinnedProject).toContainText(project.name);
		await expect(pinnedProject.getByRole('button', { name: project.name, exact: true })).toHaveAttribute('aria-expanded', 'true');
		await expect(chatSidebar.locator(projectChatRows)).toHaveCount(2);
		const chatProjectRow = chatSidebar.locator(`[data-project-id="${project.projectId}"]`);
		const chatToolbar = chatProjectRow.locator('.ash-sessions-list-actions');
		await expect(chatToolbar.getByRole('button', { name: 'New chat in this project', exact: true }).locator('[data-ash-icon-id="add-large"]')).toBeAttached();
		await chatToolbar.getByRole('button', { name: 'Unpin project', exact: true }).press('Enter');
		await expect(chatProjectRow).toHaveCount(0);
		await expect(chatSidebar.locator('[data-parent-section="recent"] .ash-chat-navigation-item')).toHaveCount(2);
		await pinSidebarProject(page, project.projectId);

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
		await chooseFixtureModel(page, activeChat(), model.model);
		const newPrompt = 'Start a different chat from the project row.';
		await sendNewChat(projectDraft, newPrompt);
		await expect(chatSidebar.locator(projectChatRows)).toHaveText([newPrompt, ...prompts]);

		await page.locator('[data-action-id="sessions.newSession"] button').click();
		await expect(activeChat().locator('.ash-chat-input-project-pill.has-project')).toHaveCount(0);
		await expect(activeChat().locator('.ash-chat-input-model-action')).toHaveText(model.model);
		await sendNewChat(new Editor(activeChat()), 'Start an independent conversation.');
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-new-artifact-button[data-creation-kind="docs"]').click();
		await expect(activeChat().locator('.ash-chat-input-artifact-pill')).toHaveAttribute('data-artifact-kind', 'docs');
		await expect(activeChat().locator('.ash-chat-input-model-action')).toHaveText(model.model);
		await sendNewChat(new Editor(activeChat()), 'Write about magnets.');
		await expect(page.locator('.ash-docs-workspace:visible .stanza-arkdown-prose')).toHaveText('Magnets attract iron.');
		await page.screenshot({ path: testInfo.outputPath('new-docs-chat.png') });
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
			const removeProject = await bindCodeProjectRemoval(application, project.projectId);
			const readProject = async () => (await client.request(APP_SERVER_METHODS['project/read'], { projectId: project.projectId })).project;
			const createSession = async (title: string) => {
				const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
					commandId: randomUUID(), access: 'workspace', title, agent: { type: 'default' }, executionTarget: { type: 'local', root },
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
			await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			await pinSidebarProject(page, project.projectId, 'zh-CN');
			const row = page.locator('.ash-sessions-list:visible').getByRole('button', { name, exact: true });
			await expect(row.locator('.ash-sessions-list-section-chevron')).toBeVisible();
			for (const { id } of members) {
				const member = page.locator(`[data-item="session:${id}"][data-parent-project-id="${project.projectId}"]`);
				await expect(member.locator('.ash-sessions-list-item[data-session-state]')).toBeVisible();
				await expect(member.locator('.ash-sessions-list-item')).toHaveCSS('padding-inline-start', '4px');
			}
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			await page.locator('.ash-projects-view').getByRole('button', { name, exact: true }).click();
			await page.locator('.ash-desktop-auxiliarybar').getByRole('tab', { name: '上下文', exact: true }).click();
			const hasLayout = async () => (await readWorkingSets(application, page)).some(entry => entry.sessionResource === `project:code:${project.projectId}`);
			await expect.poll(hasLayout).toBe(true);
			const dialog = page.getByRole('dialog').filter({ hasText: '移除项目“分页”？' });
			const openRemove = async () => {
				await row.focus();
				await removeProject(page);
				await expect(dialog).toContainText('项目将永久移除，其中的聊天和 Code 会话将被归档。');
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
			await expect.poll(hasLayout).toBe(false);
			expect(await statuses()).toEqual(['archived', 'archived', 'active']);
			const added = await createProject();
			await pinSidebarProject(page, added.projectId, 'zh-CN');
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
		await application.evaluate(({ app }, path) => app.setPath('documents', path), directory);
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
				commandId: randomUUID(), access: 'workspace', title: 'Previous Code conversation',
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
			const newProject = async () => {
				await page.locator('.ash-sessions-list[data-mode="code"]:visible').getByRole('button', { name: '分组和排序' }).press('Enter');
				await page.getByRole('menuitem', { name: '创建项目', exact: true }).press('Enter');
			};
			const dialog = page.getByRole('dialog', { name: '创建项目', exact: true });
			const submit = dialog.getByRole('button', { name: '创建', exact: true });
			const workspace = active.locator('.ash-sessions-workspace-picker');
			const newSession = page.locator('[data-action-id="sessions.newSession"] button');
			const projectName = dialog.getByRole('textbox', { name: '你正在做什么？', exact: true });

			await newProject();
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
			await newProject();
			await projectName.fill('Project using a trusted folder');
			await dialog.getByRole('button', { name: '添加文件夹', exact: true }).click();
			await submit.click();
			await expect(workspace).toHaveAccessibleName(`项目：Project using a trusted folder ${secondFolder}`);
			await expect(page.getByRole('dialog', { name: /是否信任/u })).toHaveCount(0);

			await newProject();
			const root = join(directory, 'Ash', 'New project');
			await expect(projectName).toHaveAttribute('placeholder', 'New project');
			await expect(dialog.getByText('Ash 将创建 ' + root, { exact: true })).toBeVisible();
			await dialog.screenshot({ path: testInfo.outputPath('project-default-folder.png') });
			await expect(access(root)).rejects.toMatchObject({ code: 'ENOENT' });
			await submit.click();
			await expect(workspace).toHaveAccessibleName(`项目：New project ${root}`);
			await access(root);
			const saved = (await connection.client.request(APP_SERVER_METHODS['project/list'], {})).projects.find(item => item.name === 'New project');
			expect(saved?.primaryFolder).toBe(pathToFileURL(root).href);
			await newSession.click();
			await expect(workspace).toHaveAccessibleName(`项目：New project ${root}`);
			await newProject();
			await expect(projectName).toHaveAttribute('placeholder', 'New project 2');
			await submit.click();
			await expect(workspace).toHaveAccessibleName(`项目：New project 2 ${root} 2`);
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
					commandId: randomUUID(), access: 'workspace', title, agent: { type: 'default' }, executionTarget: { type: 'local', root: directory },
				});
				sessionIds.push(session.sessionId);
			}
			const codeProjects = async () => (await client.request(APP_SERVER_METHODS['project/list'], { scope: 'code' })).projects;
			expect(await codeProjects()).toEqual([]);
			let page = await workbench.openAgentsWindow(target.kind);
			const openCode = () => page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			await openCode();
			await expect.poll(async () => (await codeProjects()).length).toBe(1);
			const projects = await codeProjects();
			expect(projects).toHaveLength(1);
			const { project } = await client.request(APP_SERVER_METHODS['project/read'], { scope: 'code', projectId: projects[0]!.projectId });
			expect(project.name).toBe(basename(directory));
			expect(project.materials).toEqual([{ kind: 'folder', name: basename(directory), path: pathToFileURL(directory).toString() }]);
			await expect.poll(async () => (await client.request(APP_SERVER_METHODS['project/read'], { scope: 'code', projectId: project.projectId })).project.sessionIds.toSorted()).toEqual(sessionIds.toSorted());
			await pinSidebarProject(page, project.projectId, 'zh-CN');
			expect((await client.request(APP_SERVER_METHODS['project/list'], { scope: 'chat' })).projects).toEqual([]);
			const guide = page.locator(`.ash-tree-indent-guide[data-tree-parent-id="section:project:${project.projectId}"]`);
			await expect(guide.first()).toHaveCSS('border-left-color', 'rgba(0, 0, 0, 0)');

			const projectRow = () => page.locator(`.ash-sessions-list:visible [data-project-id="${project.projectId}"]`);
			const header = () => projectRow().getByRole('button', { name: project.name, exact: true });
			const toolbar = projectRow().locator('.ash-sessions-list-actions');
			const newConversation = toolbar.getByRole('button', { name: '在此项目中新建会话', exact: true });
			const more = toolbar.getByRole('button', { name: '更多项目操作', exact: true });
			const expectProjectMenu = () => expect(page.getByRole('menu').getByRole('menuitem').locator('.ash-button-label')).toHaveText([
				'取消置顶', '重命名', '编辑', '机器人管理', '归档', '删除',
			]);
			await header().press('Tab');
			await expect(toolbar.getByRole('button', { name: '取消置顶项目', exact: true })).toBeFocused();
			await page.keyboard.press('Tab');
			await expect(more).toBeFocused();
			await page.keyboard.press('Tab');
			await expect(newConversation).toBeFocused();
			await header().click({ button: 'right' });
			await expectProjectMenu();
			await page.keyboard.press('Escape');
			await header().press('Shift+F10');
			await expectProjectMenu();
			await page.keyboard.press('Escape');
			await expect(projectRow()).toHaveAttribute('data-parent-section', 'pinned');
			await expect(newConversation).toBeVisible();
			await toolbar.getByRole('button', { name: '取消置顶项目', exact: true }).press('Enter');
			await expect(projectRow()).toHaveCount(0);
			await pinSidebarProject(page, project.projectId, 'zh-CN');
			await header().press('Shift+F10');
			await expectProjectMenu();
			await page.getByRole('menuitem', { name: '编辑', exact: true }).click();
			const edit = page.getByRole('dialog', { name: '编辑', exact: true });
			await expect(edit.getByRole('textbox', { name: '你正在做什么？', exact: true })).toHaveValue(project.name);
			await expect(edit.getByRole('list', { name: '源文件夹' }).getByText(basename(directory), { exact: true })).toBeVisible();
			await edit.getByRole('button', { name: '取消', exact: true }).click();
			await expect(header()).toBeFocused();

			const row = page.locator(`[data-item="session:${sessionIds[0]}"]`).locator(':scope > button.ash-sessions-list-item');
			await row.press('Shift+F10');
			for (const name of ['重命名', '从项目中移除', '比较 Agent…']) {
				await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
			}
			await expect(page.getByRole('menuitem', { name: '显示会话回顾', exact: true })).toHaveCount(0);
			await page.keyboard.press('Escape');
			await expect(row).toBeFocused();

			const removeProject = await bindCodeProjectRemoval(application, project.projectId);
			page = await workbench.reopenAgentsWindow(application, page);
			await openCode();
			await header().press('Shift+F10');
			await expectProjectMenu();
			await page.keyboard.press('Escape');
			await removeProject(page);
			const confirmation = page.getByRole('dialog').filter({ hasText: '项目将永久移除，其中的聊天和 Code 会话将被归档。' });
			await confirmation.getByRole('button', { name: '移除', exact: true }).click();
			await expect.poll(codeProjects).toEqual([]);

			page = await workbench.reopenAgentsWindow(application, page);
			await openCode();
			const { sessions } = await client.request(APP_SERVER_METHODS['session/list'], {});
			for (const id of sessionIds) {
				expect(sessions.find(session => session.sessionId === id)?.status).toBe('archived');
				await expect(page.locator(`[data-item="session:${id}"]`)).toHaveCount(0);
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
		const filter = () => page.getByRole('toolbar', { name: '项目操作', exact: true }).getByRole('button', { name: '项目排序', exact: true });
		const showSort = async () => {
			await filter().click();
			return page.getByRole('menu');
		};
		const assertSelected = async (label: string) => {
			const menu = await showSort();
			await expect(menu.getByRole('menuitemradio', { name: label, exact: true })).toHaveAttribute('aria-checked', 'true');
			await expect(menu.locator('[aria-checked="true"]')).toHaveCount(1);
			await page.keyboard.press('Escape');
		};
		await openProjects();
		for (const name of ['Alpha', 'Zebra']) {
			await page.getByRole('toolbar', { name: '项目操作', exact: true }).getByRole('button', { name: '新建项目', exact: true }).click();
			const dialog = page.getByRole('dialog', { name: '创建项目' });
			await dialog.getByRole('textbox', { name: '你正在做什么？', exact: true }).fill(name);
			await dialog.getByRole('button', { name: '创建', exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await expect(page.locator('.ash-projects').getByRole('textbox', { name: '在项目中新建聊天', exact: true })).toBeVisible();
			await openProjects();
			await expect(page.locator('.ash-projects-view [data-project-id] time').first()).toBeVisible();
		}
		for (const { label, order } of [
			{ label: '按名称', order: ['Alpha', 'Zebra'] },
			{ label: '最近更新', order: ['Zebra', 'Alpha'] },
			{ label: '创建时间', order: ['Zebra', 'Alpha'] },
		]) {
			await (await showSort()).getByRole('menuitemradio', { name: label, exact: true }).click();
			await page.locator('.ash-sessions-activity-content').getByRole('button', { name: '新建聊天', exact: true }).click();
			await openProjects();
			await expect(page.locator('.ash-projects-view .ash-project-card-name')).toHaveText(order);
			await assertSelected(label);
		}
		({ workbench } = await reloadWorkbench());
		page = workbench.page;
		await openProjects();
		await expect(page.locator('.ash-projects-view .ash-project-card-name')).toHaveText(['Zebra', 'Alpha']);
		await assertSelected('创建时间');
		await filter().focus();
		await page.keyboard.press('Alt+F1');
		await expect(page.getByRole('dialog').getByRole('textbox')).toHaveValue(/选择「项目排序」更改顺序/);
		await page.keyboard.press('Escape');
		await page.screenshot({ path: testInfo.outputPath('projects-sort-restored.png') });
	});
});

test(
	'Sessions Projects renames through Edit and persists across reopened windows',
	{ tag: ['@browser-app-server', '@electron-app-server'] },
	async ({ application, target, workbench, testWorkspace }, testInfo) => {
		if ('windows' in application) await application.evaluate(({ app }, path) => app.setPath('documents', path), testWorkspace.directory);
		let page = await workbench.openAgentsWindow(target.kind);
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		await page.getByRole('toolbar', { name: 'Project actions', exact: true }).getByRole('button', { name: 'New project', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Create a project' });
		await dialog
			.getByRole('textbox', { name: 'What are you working on?', exact: true })
			.fill('Project edit fixture');
		await dialog.getByRole('textbox', { name: 'Instructions', exact: true }).focus();
		await page.keyboard.insertText('Keep the project goals when renaming.');
		await dialog.getByRole('button', { name: 'Create', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		const projects = () => page.locator('.ash-projects');
		const header = () => projects().locator('.ash-projects-page-header');
		const more = page.getByRole('button', { name: 'Project menu', exact: true });
		const overview = header().getByRole('tab', { name: 'Overview', exact: true });
		await expect(overview).toHaveAttribute('aria-selected', 'true');
		await expect(page.locator('.ash-sessions-titlebar .ash-projects-page-header')).toHaveCount(0);
		const [tabBounds, headerBounds] = await Promise.all([header().getByRole('tablist').boundingBox(), header().boundingBox()]);
		const back = page.getByRole('navigation', { name: 'Project breadcrumbs' }).getByRole('button', { name: 'Projects', exact: true });
		const detail = (await projects().locator('.ash-projects-detail-card').first().boundingBox())!;
		expect((await back.boundingBox())!.y).toBeLessThan(headerBounds!.y);
		expect(tabBounds!.x).toBeCloseTo(detail.x, 0);
		expect(tabBounds!.y + tabBounds!.height).toBeLessThan(detail.y);
		await header().getByRole('tab', { name: 'Sources', exact: true }).click();
		await expect(projects().getByRole('region', { name: 'Context', exact: true })).toBeVisible();
		await back.click();
		const projectRow = page.locator('.ash-projects-view [data-project-id]').filter({
			has: page.getByRole('button', { name: 'Project edit fixture', exact: true }),
		});
		const cardMore = projectRow.getByRole('button', { name: 'More Actions', exact: true });
		const projectSettings = page.getByRole('menuitem', { name: 'Edit', exact: true });
		const projectMenu = page.getByRole('menu').filter({ has: projectSettings });
		await cardMore.press('Enter');
		await expect(projectMenu).toHaveCSS('min-width', '128px');
		await expect(projectMenu.locator('.ash-menu-action-icon')).toHaveCount(0);
		const hasScheduler = await projectMenu.getByRole('menuitem', { name: 'Add to Symphony', exact: true }).isVisible();
		await expect(projectMenu.locator('.ash-menu-keybinding')).toHaveText(['P', 'D', 'E', ...(hasScheduler ? ['S'] : []), 'A', process.platform === 'darwin' ? '⌫' : 'Delete']);
		await page.screenshot({ path: testInfo.outputPath('project-card-menu.png') });
		await page.keyboard.press('Escape');
		await expect(cardMore).toBeFocused();
		await projectRow.getByRole('button', { name: 'Pin project', exact: true }).click();
		await expect(projectRow.getByRole('button', { name: 'Unpin project', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await projectRow.getByRole('button', { name: 'Project edit fixture', exact: true }).click();
		await header().getByRole('tab', { name: 'Sources', exact: true }).click();
		await more.press('Enter');
		await expect(projectMenu).toHaveCSS('min-width', '128px');
		await expect(projectMenu.locator('.ash-menu-action-icon')).toHaveCount(0);
		await expect(projectMenu.locator('.ash-menu-keybinding')).toHaveText(['R', 'E', 'A', process.platform === 'darwin' ? '⌫' : 'Delete']);
		await projectSettings.press('Enter');
		const settings = page.getByRole('dialog', { name: 'Edit', exact: true });
		const input = settings.getByRole('textbox', { name: 'What are you working on?', exact: true });
		await expect(input).toHaveValue('Project edit fixture');
		await input.fill('  Renamed project  ');
		const memoryButton = settings.getByRole('button', { name: 'Project memory', exact: true });
		await memoryButton.click();
		const memory = page.getByRole('dialog', { name: 'Project memory', exact: true });
		await expect(memory).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(memory).toHaveCount(0);
		await expect(memoryButton).toBeFocused();
		await expect(input).toHaveValue('  Renamed project  ');
		await settings.getByRole('button', { name: 'Save changes', exact: true }).click();
		await expect(settings).toHaveCount(0);
		await expect(more).toBeFocused();
		await expect(projects()).toHaveAccessibleName('Renamed project');
		await expect(header().getByRole('tab', { name: 'Sources', exact: true })).toHaveAttribute('aria-selected', 'true');
		if ('windows' in application) await access(join(testWorkspace.directory, 'Ash', 'Project edit fixture'));
		await page.screenshot({ path: testInfo.outputPath('project-sources-pinned.png') });
		page = await workbench.reopenAgentsWindow(application, page);
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const card = page.locator('.ash-projects-view').getByRole('button', { name: 'Renamed project', exact: true });
		await card.press('Shift+F10');
		await page.keyboard.press('e');
		const cardSettings = page.getByRole('dialog', { name: 'Edit', exact: true });
		const cardName = cardSettings.getByRole('textbox', { name: 'What are you working on?', exact: true });
		await expect(cardName).toHaveValue('Renamed project');
		await cardName.fill('Renamed from card');
		await cardSettings.getByRole('button', { name: 'Save changes', exact: true }).click();
		await expect(cardSettings).toHaveCount(0);
		const renamed = page.locator('.ash-projects-view').getByRole('button', { name: 'Renamed from card', exact: true });
		await expect(renamed).toBeFocused();
		await expect(page.locator('.ash-projects-view').getByRole('button', { name: 'Unpin project', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await renamed.click();
		await expect(projects()).toHaveAccessibleName('Renamed from card');
		if ('windows' in application) await access(join(testWorkspace.directory, 'Ash', 'Project edit fixture'));
		await expect(projects().locator('.ash-projects-description')).toHaveText('Keep the project goals when renaming.');
	},
);


test('New project reveals Projects behind Scheduled before focusing the dialog', { tag: ['@electron-app-server'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'chat');
	const navigation = page.locator('.ash-sessions-activity-content');
	const projects = navigation.getByRole('button', { name: 'Projects', exact: true });
	await projects.click();
	await expect(page.locator('.ash-projects')).toBeVisible();
	await navigation.getByRole('button', { name: 'Scheduled', exact: true }).click();
	await expect(page.locator('[data-custom-view-id="sessions.customView.scheduled"]')).toBeVisible();
	await projects.hover();
	await navigation.getByRole('button', { name: 'New project', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Create a project' });
	await expect(dialog).toBeVisible();
	await expect(dialog.getByRole('textbox', { name: 'What are you working on?' })).toBeFocused();
});

test('Projects navigation opens the creation dialog from its trailing action', async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind);
	const row = page.locator('[data-action-id="sessions.open.projects"]');
	const toolbar = row.getByRole('toolbar');
	const add = toolbar.getByRole('button', { name: 'New project', exact: true });
	await page.mouse.move(0, 0);
	await expect(toolbar).toHaveCSS('opacity', '0');
	await row.hover();
	await expect(toolbar).toHaveCSS('opacity', '1');
	await page.mouse.move(0, 0);
	await expect(toolbar).toHaveCSS('opacity', '0');
	const projects = row.getByRole('button', { name: 'Projects', exact: true });
	await projects.press('Tab');
	await expect(add).toBeFocused();
	await expect(toolbar).toHaveCSS('opacity', '1');
	await add.press('Shift+Tab');
	await expect(projects).toBeFocused();
	await expect(toolbar).toHaveCSS('opacity', '1');
	await projects.press('Shift+Tab');
	await expect(toolbar).toHaveCSS('opacity', '0');
	await row.hover();
	await add.hover();
	await expect(toolbar).toHaveCSS('opacity', '1');
	const bounds = await row.boundingBox();
	const button = await add.boundingBox();
	expect(button!.x).toBeGreaterThan(bounds!.x + bounds!.width / 2);
	expect(button!.x + button!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width);
	await add.click();
	await expect(page.getByRole('dialog', { name: 'Create a project' })).toBeVisible();
});

test('Sessions Projects replaces material categories and supports keyboard creation', async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind);
	const navigation = page.locator('.ash-sessions-activity-content');
	await navigation.getByRole('button', { name: 'Projects', exact: true }).click();
	const projects = page.locator('.ash-projects');
	await expect(projects).toBeVisible();
	if (target.appServerMode === 'disabled') {
		await expect(projects.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
	} else {
		await expect(projects.getByRole('heading', { name: 'No projects', exact: true })).toBeVisible();
	}
	const breadcrumb = page.locator('.ash-sessions-titlebar').getByRole('navigation', { name: 'Project navigation' });
	await expect(breadcrumb).toHaveCount(0);
	await expect(page.locator('.ash-sessions-titlebar-center-left')).toBeHidden();
	await expect(projects.getByRole('navigation', { name: 'Project navigation' })).toHaveCount(0);
	await expect(page.getByRole('region', { name: 'Primary sidebar', exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Library', exact: true })).toHaveCount(0);
	await expect(projects.getByRole('button', { name: 'Import', exact: true })).toHaveCount(0);
	await page.getByRole('toolbar', { name: 'Project actions', exact: true }).getByRole('button', { name: 'New project', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Create a project' });
	await expect(dialog.getByRole('textbox', { name: 'What are you working on?' })).toBeFocused();
	await expect(dialog.getByRole('button', { name: 'Create', exact: true })).toBeEnabled();
	await dialog.getByRole('textbox', { name: 'What are you working on?' }).fill('Design research');
	await expect(dialog.getByRole('button', { name: 'Create', exact: true })).toBeEnabled();
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Discard', exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole('toolbar', { name: 'Project actions', exact: true }).getByRole('button', { name: 'New project', exact: true })).toBeFocused();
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
	const create = page.getByRole('toolbar', { name: 'Project actions', exact: true }).getByRole('button', { name: 'New project', exact: true });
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

test('Sessions Projects persists instructions through a real backend and reopened window', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
	if ('windows' in application) await application.evaluate(({ app }, path) => app.setPath('documents', path), testWorkspace.directory);
	let page = await workbench.openAgentsWindow(target.kind);
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Projects', exact: true }).click();
	let projects = page.locator('.ash-projects');
	await expect(projects.getByText('No projects', { exact: true })).toBeVisible();
	await expect(projects.getByRole('tablist')).toHaveCount(0);
	await page.screenshot({ path: testInfo.outputPath('projects-empty.png') });
	await page.getByRole('toolbar', { name: 'Project actions', exact: true }).getByRole('button', { name: 'New project', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Create a project' });
	await dialog.getByRole('textbox', { name: 'What are you working on?' }).fill('Research workspace');
	await dialog.getByRole('textbox', { name: 'Instructions', exact: true }).focus();
	await page.keyboard.insertText('Collect images, papers and working documents.');
	if ('windows' in application) await expect(dialog.getByText('Ash will create ' + join(testWorkspace.directory, 'Ash', 'Research workspace'), { exact: true })).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('projects-create.png') });
	await dialog.getByRole('button', { name: 'Create', exact: true }).click();
	await expect(dialog).toHaveCount(0);
	if ('windows' in application) await access(join(testWorkspace.directory, 'Ash', 'Research workspace'));
	const projectCard = page.locator('.ash-projects-view').getByRole('button', { name: 'Research workspace', exact: true });
	await expect(projects.getByRole('heading', { level: 1 })).toHaveCount(0);
	await expect(projects).toHaveAccessibleName('Research workspace');
	await expect(projects.getByRole('tab', { name: 'Overview', exact: true })).toHaveAttribute('aria-selected', 'true');
	await page.screenshot({ path: testInfo.outputPath('projects-detail.png') });
	await expect(projects.getByText('Collect images, papers and working documents.', { exact: true })).toBeVisible();
	await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
	await expect(projects.getByRole('tablist')).toHaveCount(0);
	await expect(projectCard).toBeVisible();
	await expect(projectCard.locator('time')).toBeVisible();
	await projectCard.hover();
	await expect(projectCard.locator('[data-ash-icon-id="projects"]')).toHaveCSS('visibility', 'visible');
	await expect(page.getByRole('tooltip').locator('.ash-sessions-list-preview')).toHaveCount(0);
	await page.screenshot({ path: testInfo.outputPath('projects-card-hover.png') });
	await page.locator('[data-action-id="sessions.search"] button:visible').click();
	const search = page.locator('.ash-sessions-search-dialog');
	await search.getByRole('combobox').fill('Research workspace');
	await search.getByRole('option', { name: /Research workspace/ }).click();
	const editInstructions = projects.getByRole('button', { name: 'Edit instructions', exact: true });
	await editInstructions.press('Enter');
	const edit = page.getByRole('dialog', { name: 'Set project instructions', exact: true });
	const instructions = edit.getByRole('textbox', { name: 'Instructions', exact: true });
	await expect(instructions).toHaveValue('Collect images, papers and working documents.');
	await expect(instructions).toBeFocused();
	await page.screenshot({ path: testInfo.outputPath('projects-instructions.png') });
	await instructions.press('ControlOrMeta+a');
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
			await row.getByRole('button', { name, exact: true }).press('Shift+F10');
			return page.getByRole('menu');
		};
		await page.locator('.ash-projects').focus();
		await page.locator('.ash-projects-view .ash-catalog-header').hover();
		const actions = rowFor(first.name).getByRole('toolbar');
		await expect(actions.getByRole('button', { name: 'More Actions', exact: true })).toHaveCSS('opacity', '0');
		await expect(actions.getByRole('button', { name: 'Pin project', exact: true })).toHaveCSS('opacity', '0');
		await actions.getByRole('button', { name: 'More Actions', exact: true }).press('Enter');
		await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
		await expect(actions.getByRole('button', { name: 'Unpin project', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await connection.close();
		({ application, workbench } = await reloadWorkbench('quit'));
		connection = await connectProfile(application, webAppServer, testWorkspace.directory, workbench.page);
		client = connection.client;
		page = await workbench.openAgentsWindow(target.kind);
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const menu = await openMenu(first.name);
		await expect(menu.getByRole('menuitem').locator('.ash-button-label')).toHaveText(['Unpin', 'Duplicate', 'Edit', 'Add to Symphony', 'Archive', 'Delete']);
		await page.keyboard.press('e');
		const edit = page.getByRole('dialog', { name: 'Edit', exact: true });
		await edit.getByRole('textbox', { name: 'What are you working on?' }).fill('Revised review plan');
		await client.request(APP_SERVER_METHODS['project/details/update'], {
			commandId: randomUUID(), projectId: first.projectId, expectedRevision: first.revision,
			name: first.name, description: 'Goals from another window', materials: [],
		});
		await edit.getByRole('button', { name: 'Save changes', exact: true }).click();
		await expect(edit.getByRole('button', { name: 'Reload and merge', exact: true })).toBeFocused();
		await edit.getByRole('button', { name: 'Reload and merge', exact: true }).click();
		await expect(edit.getByRole('textbox', { name: 'Instructions', exact: true })).toHaveValue('Goals from another window');
		await edit.getByRole('button', { name: 'Save changes', exact: true }).click();
		await expect(edit).toHaveCount(0);
		await expect(rowFor('Revised review plan')).toBeVisible();
		const revisedMenu = await openMenu('Revised review plan');
		await expect(revisedMenu.getByRole('menuitem', { name: 'Unpin', exact: true })).toBeVisible();
		await page.keyboard.press('a');
		await page.getByRole('dialog').getByRole('button', { name: 'Archive', exact: true }).click();
		await expect(rowFor('Revised review plan')).toHaveCount(0);
		expect((await client.request(APP_SERVER_METHODS['project/read'], { projectId: first.projectId })).project.status).toBe('archived');
		await expect((await openMenu(second.name)).getByRole('menuitem', { name: 'Delete', exact: true })).toBeVisible();
		await page.keyboard.press(process.platform === 'darwin' ? 'Backspace' : 'Delete');
		const confirm = page.getByRole('dialog', { name: 'Confirm', exact: true });
		await expect(confirm).toContainText('Chats, Code sessions, GitHub issues and source files will be kept.');
		await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
		await expect(rowFor(second.name)).toHaveCount(1);
		await (await openMenu(second.name)).getByRole('menuitem', { name: 'Delete', exact: true }).click();
		await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
		await expect(rowFor(second.name)).toHaveCount(0);
		await expect(page.locator('.ash-projects').getByText('No projects', { exact: true })).toBeVisible();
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

test('Sessions Projects card navigation and creation are localized in Chinese', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, restartWorkbench, testWorkspace }, testInfo) => {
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
					commandId: randomUUID(), access: 'profile', title: '资料整理会话', executionTarget: null, agent: { type: 'default' },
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
	const sidebar = page.locator('[data-part="customview"]').getByRole('navigation', { name: '项目', exact: true });
	const toolbar = page.getByRole('toolbar', { name: '项目操作', exact: true });
	const editor = page.locator('[data-part="editor"] .ash-projects');
	const rows = sidebar.locator('.ash-project-card-open');
	const first = rows.first();
	const second = rows.last();
	await expect(rows).toHaveCount(2);
	await expect(chatSidebar).toBeVisible();
	const back = page.locator('.ash-sessions-titlebar-center-left').getByRole('button', { name: '项目', exact: true });
	await first.focus();
	await first.press('ArrowDown');
	await expect(second).toBeFocused();
	await second.hover();
	const hoveredRow = second.locator('..');
	await expect(hoveredRow).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	await expect(second).toHaveCSS('outline-style', 'solid');
	await expect(second).toHaveCSS('outline-offset', '-1px');
	await expect(second).toHaveCSS('border-radius', await hoveredRow.evaluate(row => getComputedStyle(row).borderRadius));
	expect(await second.boundingBox()).toEqual(await hoveredRow.boundingBox());
	await page.screenshot({ path: testInfo.outputPath('project-row-focus.png') });
	const secondName = (await second.getAttribute('aria-label'))!;
	await second.press('Enter');
	await expect(editor).toHaveAccessibleName(secondName);
	await expect(sidebar).toBeHidden();
	await back.click();
	await expect(second).toBeFocused();
	await second.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/按 Enter 打开详情/);
	await page.keyboard.press('Escape');
	await expect(second).toBeFocused();
	await second.press('ArrowUp');
	const selected = (await first.getAttribute('aria-label'))!;
	await first.press('Enter');
	await expect(editor).toHaveAccessibleName(selected);
	const globalSearch = page.locator('[data-action-id="sessions.search"] button:visible');
	await globalSearch.click();
	const search = page.locator('.ash-sessions-search-dialog');
	await search.getByRole('combobox').fill('资料整理');
	await expect(search.getByRole('option', { name: /^资料整理(?:\s|$)/u })).toBeVisible();
	await search.getByRole('combobox').press('Escape');
	await expect(globalSearch).toBeFocused();
	await expect(editor).toHaveAccessibleName(selected);
	await back.click();
	await expect(rows).toHaveCount(2);
	const project = sidebar.getByRole('button', { name: '资料整理', exact: true });
	await expect(project).not.toHaveAttribute('aria-expanded');
	await project.press('Shift+F10');
	await page.getByRole('menuitem', { name: '置顶', exact: true }).click();
	const chatProject = chatSidebar.getByRole('button', { name: '资料整理', exact: true });
	await chatProject.press('ArrowRight');
	const conversation = chatSidebar.locator('[data-parent-project]').getByRole('button', { name: '资料整理会话', exact: true });
	await expect(conversation).toBeVisible();
	await project.click();
	await editor.getByRole('tab', { name: '来源', exact: true }).click();
	await expect(editor.getByText('资料.txt', { exact: true })).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('projects-sidebar-chinese.png') });
	const modes = page.locator('.ash-window-mode-control');
	await modes.getByRole('button', { name: 'Code', exact: true }).click();
	await expect(sidebar).toBeHidden();
	await expect(activity).toBeVisible();
	await activity.click();
	await expect(sidebar).toBeVisible();
	await expect(sidebar.getByRole('button', { name: '资料整理', exact: true })).toHaveCount(0);
	await expect(sidebar.getByRole('button', { name: '设计调研', exact: true })).toHaveCount(0);
	await modes.getByRole('button', { name: 'Ash', exact: true }).click();
	await expect(chatSidebar).toBeVisible();
	await expect(sidebar).toBeHidden();
	await expect(chatProject).toHaveAttribute('aria-expanded', 'true');
	await expect(conversation).toBeVisible();
	await chatProject.press('ArrowLeft');
	await activity.click();
	await expect(chatProject).toHaveAttribute('aria-expanded', 'false');
	await expect(conversation).toHaveCount(0);
	await sidebar.getByRole('button', { name: selected, exact: true }).click();
	await expect(editor).toHaveAccessibleName(selected);
	const commands = new QuickAccess(page);
	await commands.runCommand('sessions.toggleArchivedProjects');
	await expect(sidebar.getByRole('heading', { name: '已归档', exact: true })).toBeFocused();
	await expect(back).toBeHidden();
	await commands.runCommand('sessions.toggleArchivedProjects');
	await expect(rows).toHaveCount(2);
	await activity.click();
	await expect(sidebar).toBeVisible();
	await toolbar.getByRole('button', { name: '新建项目', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: '创建项目' });
	const projectName = dialog.getByRole('textbox', { name: '你正在做什么？' });
	await expect(projectName).toBeFocused();
	await expect(dialog.getByRole('textbox', { name: '指令' })).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('projects-chinese.png') });
	await projectName.fill('新项目');
	await dialog.getByRole('button', { name: '创建', exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(editor).toHaveAccessibleName('新项目');
	await back.click();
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
			? { projects: '项目', edit: '编辑', name: '你正在做什么？', save: '保存更改', reload: '重载并合并', folder: '使用文件夹', saved: '使用已保存的值', draft: '保留草稿' }
			: { projects: 'Projects', edit: 'Edit', name: 'What are you working on?', save: 'Save changes', reload: 'Reload and merge', folder: 'Use a folder', saved: 'Use saved value', draft: 'Keep draft' };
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
			await row.getByRole('button', { name: locale === 'zh-CN' ? '更多操作' : 'More Actions', exact: true }).click();
			await page.getByRole('menuitem', { name: copy.edit, exact: true }).click();
			const dialog = page.getByRole('dialog', { name: copy.edit });
			const name = dialog.getByRole('textbox', { name: copy.name });
			const goals = dialog.getByRole('textbox', { name: locale === 'zh-CN' ? '指令' : 'Instructions', exact: true });
			await name.fill('My draft name');
			await application.evaluate(({ dialog }, directory) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] }); }, directory);
			await dialog.getByRole('button', { name: copy.folder, exact: true }).click();
			await expect(dialog.locator('.ash-projects-folder-choice button')).toHaveText(directory.split('/').at(-1)!);
			const remote = (await client.request(APP_SERVER_METHODS['project/details/update'], { commandId: randomUUID(), projectId, expectedRevision: created.revision, name: created.name, description: 'Goals from another window', materials: [retained, added] })).project;
			await dialog.getByRole('button', { name: copy.save }).click();
			await expect(dialog.getByRole('button', { name: copy.reload })).toBeFocused();
			await expect(name).toHaveValue('My draft name');
			await dialog.getByRole('button', { name: copy.reload }).press('Enter');
			await expect(goals).toHaveValue(remote.description);
			await expect(name).toHaveValue('My draft name');
			await expect(dialog.getByRole('combobox')).toHaveCount(0);
			await goals.press('ControlOrMeta+a');
			await page.keyboard.insertText('My draft goals');
			const newer = (await client.request(APP_SERVER_METHODS['project/details/update'], { commandId: randomUUID(), projectId, expectedRevision: remote.revision, name: 'Name from another window', description: 'Newer saved goals', materials: remote.materials })).project;
			await dialog.getByRole('button', { name: copy.save }).click();
			await dialog.getByRole('button', { name: copy.reload }).click();
			const choices = dialog.getByRole('combobox');
			await expect(choices).toHaveCount(2);
			await expect(choices.first()).toBeFocused();
			await expect(dialog.getByRole('button', { name: copy.save })).toBeDisabled();
			await choices.first().selectOption({ label: copy.saved });
			await goals.press('ControlOrMeta+a');
			await page.keyboard.insertText('My revised draft goals');
			await choices.last().selectOption({ label: copy.saved });
			await choices.last().selectOption({ label: copy.draft });
			await expect(name).toHaveValue(newer.name);
			await expect(goals).toHaveValue('My revised draft goals');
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
