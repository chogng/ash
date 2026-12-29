import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { DEVELOPMENT_DIR_PERMISSIONS } from '../../../../src/ash/platform/workspace/common/workspaceTrust.js';
import { StorageScope } from '../../../../src/ash/platform/storage/common/storage.js';
import type { Page } from '@playwright/test';
import type { PlaywrightApplication } from '../../../automation/playwrightDriver.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { Editor } from '../../../automation/editor.js';
import { readStorageEntries } from '../../../automation/storage.js';
import { expect, test } from '../../../automation/test.js';
import { connectProfile } from './sessionProfileFixture.js';

async function seedCodeProject(client: Awaited<ReturnType<typeof connectProfile>>['client'], root: string, name: string): Promise<void> {
	const { revision } = await client.request(APP_SERVER_METHODS['config/read'], {});
	await client.request(APP_SERVER_METHODS['config/directoryGrants/set'], {
		path: root, expectedRevision: revision, commandId: randomUUID(), permissions: [...DEVELOPMENT_DIR_PERMISSIONS],
	});
	await client.request(APP_SERVER_METHODS['project/create'], {
		projectId: randomUUID(), commandId: randomUUID(), name, description: '', scope: 'code',
		materials: [{ kind: 'folder', name, path: pathToFileURL(root).toString() }],
	});
}

async function createCodeSessions(application: PlaywrightApplication, page: Page, root: string, titles: readonly string[]) {
	const connection = await connectProfile(application, undefined, root, page);
	const sessions = [];
	try {
		for (const title of titles) {
			const { session } = await connection.client.request(APP_SERVER_METHODS['session/create'], {
				commandId: randomUUID(), access: 'workspace', title, agent: { type: 'default' },
				executionTarget: { type: 'local', root },
			});
			sessions.push({ title, threadId: session.threads[0]!.threadId });
		}
		return sessions;
	} finally {
		await connection.close();
	}
}

async function selectCodeSession(page: Page, session: { title: string; threadId: string; }): Promise<void> {
	await page.locator('.ash-sessions-list-item').filter({ hasText: session.title }).click();
	await expect(page.locator('.ash-sessions-chat-slot.active:visible .ash-chat')).toHaveAttribute('data-thread-id', session.threadId);
}

test('Code project and session restore their own views in the same dock', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }) => {
	const root = testWorkspace.directory;
	const connection = await connectProfile(application, undefined, root, workbench.page, { directoryGrantsHost: true });
	try {
		await seedCodeProject(connection.client, root, 'Compiler project');
	} finally { await connection.close(); }
	const [session] = await createCodeSessions(application, workbench.page, root, ['Compiler edits']);
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const dock = page.locator('[data-part="editor"] .ash-desktop-auxiliarybar');
	const file = dock.getByRole('treeitem', { name: 'main.ts', exact: true });
	const tab = page.getByRole('tab', { name: 'main.ts', exact: true });
	const toggle = page.locator('[data-action-id="sessions.projects.toggleDetails"]');
	const openProject = async () => {
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		await page.locator('.ash-projects-view').getByRole('button', { name: 'Compiler project', exact: true }).click();
		await expect(toggle).toBeVisible();
	};
	await selectCodeSession(page, session!);
	await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
	await file.dblclick();
	await expect(tab).toHaveAttribute('aria-selected', 'true');
	const original = await dock.elementHandle();
	try {
		await openProject();
		await dock.getByRole('tab', { name: 'Context' }).click();
		expect(await dock.evaluate((node, previous) => node === previous, original)).toBe(true);
		await toggle.click();
		await expect(dock).toBeHidden();
		await selectCodeSession(page, session!);
		await expect(tab).toHaveAttribute('aria-selected', 'true');
		await expect(file).toBeVisible();
		expect(await dock.evaluate((node, previous) => node === previous, original)).toBe(true);
		await openProject();
		await expect(dock).toBeHidden();
		await toggle.click();
		await expect(dock.getByRole('tab', { name: 'Context', selected: true })).toBeVisible();
	} finally { await original?.dispose(); }
});

test('Code sessions restore the selected tab and their own collapsed Files layout after relaunch', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace, reloadWorkbench }) => {
	await writeFile(join(testWorkspace.directory, 'other.ts'), 'export const other = 2;\n');
	const [first, second] = await createCodeSessions(application, workbench.page, testWorkspace.directory, ['Compiler work', 'Workbench work']);
	let page = await workbench.openAgentsWindow(target.kind, 'code');
	const editor = () => page.locator('[data-part="editor"]');
	const details = () => editor().locator('.ash-desktop-auxiliarybar');
	const content = () => editor().locator('[data-editor-tool="files"] .ash-editor-group > .ash-editor-group-content');
	const tab = (name: string) => page.getByRole('tab', { name, exact: true });
	const toggle = () => page.getByRole('button', { name: 'Toggle Side Panel', exact: true }).click();
	const openFile = async (name: string) => {
		await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
		await details().getByRole('treeitem', { name, exact: true }).dblclick();
		await expect(tab(name)).toHaveAttribute('aria-selected', 'true');
	};
	await selectCodeSession(page, first!);
	await openFile('main.ts');
	const mainPart = page.locator('.ash-code-editor-groups');
	const originalMain = await mainPart.elementHandle();
	const originalBar = await details().elementHandle();
	try {
		await new QuickAccess(page).runCommand('ash.sessions.toggleDetails');
		await expect(details()).toBeHidden();
		await toggle();
		await expect(editor()).toBeHidden();
		await selectCodeSession(page, second!);
		await openFile('other.ts');
		expect(await mainPart.evaluate((node, original) => node === original, originalMain)).toBe(true);
		expect(await details().evaluate((node, original) => node === original, originalBar)).toBe(true);
	} finally {
		await originalMain?.dispose();
		await originalBar?.dispose();
	}
	await tab('Files').click();
	await expect(tab('Files')).toHaveAttribute('aria-selected', 'true');
	await toggle();
	await expect(editor()).toBeHidden();
	await selectCodeSession(page, first!);
	await expect(editor()).toBeHidden();
	await toggle();
	await expect(tab('main.ts')).toHaveAttribute('aria-selected', 'true');
	await expect(tab('other.ts')).toHaveCount(0);
	await expect(details()).toBeHidden();
	await selectCodeSession(page, second!);
	await expect(editor()).toBeHidden();
	await toggle();
	await expect(tab('Files')).toHaveAttribute('aria-selected', 'true');
	await expect(tab('other.ts')).toBeVisible();
	await expect(details()).toBeVisible();
	await new QuickAccess(page).runCommand('ash.sessions.hideEditor');
	await expect(content()).toBeHidden();
	await expect(details()).toBeVisible();
	await toggle();
	await expect(editor()).toBeHidden();
	await toggle();
	await expect(details()).toBeVisible();
	await expect(content()).toBeHidden();

	({ workbench } = await reloadWorkbench('quit'));
	page = await workbench.openAgentsWindow(target.kind, 'code');
	await expect(details()).toBeVisible();
	await expect(content()).toBeHidden();
	await selectCodeSession(page, first!);
	await expect(tab('main.ts')).toHaveAttribute('aria-selected', 'true');
	await expect(details()).toBeHidden();
	await expect(content()).toBeVisible();
	await selectCodeSession(page, second!);
	await expect(tab('Files')).toHaveAttribute('aria-selected', 'true');
	await expect(tab('main.ts')).toHaveCount(0);
	await expect(details()).toBeVisible();
	await expect(content()).toBeHidden();
	await new QuickAccess(page).runCommand('ash.sessions.showEditor');
	await expect(content()).toBeVisible();
});

test.describe('Shared Code side panel', () => {
	test.use({ electronUserSettings: { 'sessions.layoutScope': 'chat-shared' } });

	test('Code workspace sessions share panel visibility and keep their own tabs', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }) => {
		const [first, second] = await createCodeSessions(application, workbench.page, testWorkspace.directory, ['First workspace', 'Second workspace']);
		const page = await workbench.openAgentsWindow(target.kind, 'code');
		const editor = page.locator('[data-part="editor"]');
		const details = editor.locator('.ash-desktop-auxiliarybar');
		const file = page.getByRole('tab', { name: 'main.ts', exact: true });
		const toggle = page.getByRole('button', { name: 'Toggle Side Panel', exact: true });
		await selectCodeSession(page, first!);
		await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
		await details.getByRole('treeitem', { name: 'main.ts', exact: true }).dblclick();
		await expect(file).toHaveAttribute('aria-selected', 'true');
		await new QuickAccess(page).runCommand('ash.sessions.toggleDetails');
		await expect(details).toBeHidden();
		await selectCodeSession(page, second!);
		await expect(editor.locator('.ash-empty-editor-group-add-tab')).toBeVisible();
		await expect(file).toHaveCount(0);
		await toggle.click();
		await expect(editor).toBeHidden();
		await selectCodeSession(page, first!);
		await expect(editor).toBeHidden();
		await toggle.click();
		await expect(file).toHaveAttribute('aria-selected', 'true');
		await expect(details).toBeHidden();
	});
});

test('Closing sessions releases empty editor groups and retains an unsaved tab', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const sessions = await createCodeSessions(application, page, testWorkspace.directory, ['Retained document', 'First empty session', 'Second empty session']);
	const commands = new QuickAccess(page);
	const chat = page.locator('.ash-sessions-chat-slot.active:visible .ash-chat');
	const groups = page.locator('[data-part="editor"] .ash-editor-group');
	const document = new Editor(page.locator('[data-editor-tool="files"] .ash-editor-group:visible'));
	const close = async (): Promise<string> => {
		await commands.runCommand('sessionsViewPane.closeSession');
		await expect(chat).toHaveAttribute('data-untitled-session-id', /.+/u);
		return (await chat.getAttribute('data-untitled-session-id'))!;
	};

	await selectCodeSession(page, sessions[0]!);
	await commands.runCommand('workbench.action.files.newUntitledFile');
	await document.waitForEditorFocus();
	await page.keyboard.insertText('Keep this unsaved content');
	await expect(document.lines).toContainText('Keep this unsaved content');
	const documentInput = await document.input.elementHandle();
	try {
		await selectCodeSession(page, sessions[1]!);
		await expect(document.lines.filter({ hasText: 'Keep this unsaved content' })).toHaveCount(0);
		await selectCodeSession(page, sessions[2]!);
		let fallback = await close();
		const count = await groups.count();
		const retired: string[] = [];

		for (let cycle = 0; cycle < 8; cycle++) {
			retired.push(fallback);
			await selectCodeSession(page, sessions[1]!);
			await selectCodeSession(page, sessions[2]!);
			fallback = await close();
		}
		await expect.poll(() => groups.count()).toBeLessThanOrEqual(count);
		await expect.poll(async () => {
			const entries = await readStorageEntries(application, page, { scope: StorageScope.WORKSPACE, id: 'sessions' });
			const state = JSON.parse(entries['sessions.viewState']?.value ?? '{}') as { drafts?: { untitledSessionId: string; }[]; };
			const drafts = new Set(state.drafts?.map(draft => draft.untitledSessionId));
			const layout = JSON.parse(entries['sessions.singlePane.layoutState']?.value ?? '[]') as { sessionResource: string; }[];
			const layouts = new Set(layout.map(item => item.sessionResource));
			return { activeStored: drafts.has(fallback), retiredStored: retired.filter(id => drafts.has(id) || layouts.has(`untitled:${id}`)) };
		}, { timeout: 10_000 }).toEqual({ activeStored: true, retiredStored: [] });

		await commands.runCommand('workbench.action.files.newUntitledFile');
		await document.waitForEditorFocus();
		await page.keyboard.insertText('Keep this document in the fallback draft');
		await expect(document.lines).toContainText('Keep this document in the fallback draft');
		await selectCodeSession(page, sessions[0]!);
		await expect(document.lines).toContainText('Keep this unsaved content');
		expect(await document.input.evaluate((element, original) => element === original, documentInput)).toBe(true);

		await page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Back', exact: true }).click();
		await expect(chat).toHaveAttribute('data-untitled-session-id', fallback);
		await expect(document.lines).toContainText('Keep this document in the fallback draft');
	} finally {
		await documentInput?.dispose();
	}
});

for (const locale of ['en', 'zh-CN']) {
	test.describe(`Editor tab restoration in ${locale}`, () => {
		test.use({ electronWindowMode: 'active', electronUserSettings: { 'workbench.locale': locale } });

		test('Files opens a project folder outside the initial workspace roots before first send', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
			const name = 'Draft project';
			const root = testInfo.outputPath('draft-project');
			await mkdir(root, { recursive: true });
			await writeFile(join(root, 'draft.txt'), 'Draft project file\n');
			const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page, { directoryGrantsHost: true });
			try {
				await seedCodeProject(connection.client, root, name);
			} finally {
				await connection.close();
			}

			const page = await workbench.openAgentsWindow(target.kind);
			await page.locator('.ash-window-mode-control').getByRole('button').nth(1).click();
			const project = page.locator('.ash-sessions-chat-slot.active .ash-sessions-workspace-picker');
			await project.click();
			await page.getByRole('menuitemradio', { name, exact: true }).click();
			await expect(project).toHaveText(name);
			const commands = new QuickAccess(page);
			await commands.runCommand('workbench.action.agentSessions.newFileTab');
			const details = page.locator('[data-part="editor"] > .ash-workbench-part-content > .ash-desktop-auxiliarybar');
			await details.getByText('draft.txt', { exact: true }).dblclick();
			await expect(page.locator('[data-editor-tool="files"] .stanza-editor-document')).toContainText('Draft project file');
			await commands.runCommand('ash.sessions.toggleDetails');
			await expect(details).toBeHidden();
		});

		test('Files and its document tab survive closing and reopening the window', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, driver, testWorkspace }, testInfo) => {
			const name = basename(testWorkspace.directory);
			const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page, { directoryGrantsHost: true });
			try {
				await seedCodeProject(connection.client, testWorkspace.directory, name);
			} finally {
				await connection.close();
			}
			let page = await workbench.openAgentsWindow(target.kind);
			// This regression closes a settled Code layout after the initial Chat entry finishes loading.
			await expect(page.locator('.ash-chat-navigation-list')).toHaveAttribute('aria-busy', 'false');
			await page.locator('.ash-window-mode-control').getByRole('button').nth(1).click();
			const groups = () => page.locator('[data-part="editor"] .ash-editor-group:visible');
			const details = () => page.locator('[data-part="editor"] .ash-desktop-auxiliarybar');
			const filesTab = () => page.getByRole('tab', { name: locale === 'en' ? 'Files' : '文件', exact: true });
			const documentTab = () => page.getByRole('tab', { name: 'main.ts', exact: true });
			const projectPicker = page.locator('.ash-sessions-chat-slot.active .ash-sessions-workspace-picker');
			await expect(projectPicker).toHaveText(locale === 'en' ? 'No project' : '无项目');
			await expect(filesTab()).toHaveCount(0);
			await projectPicker.click();
			await page.getByRole('menuitemradio', { name, exact: true }).click();
			await expect(projectPicker).toHaveText(name);
			await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
			await expect(details()).toBeVisible();
			await details().getByText('main.ts', { exact: true }).dblclick();
			await expect(documentTab()).toHaveAttribute('aria-selected', 'true');
			for (let reopen = 0; reopen < 2; reopen++) {
				page = await workbench.reopenAgentsWindow(application, page);
				await expect(groups()).toHaveCount(1);
				await expect(documentTab()).toHaveAttribute('aria-selected', 'true');
				await new Editor(groups()).waitForEditorContents(text => text.includes('const value = 1;'));
				await filesTab().click();
				await expect(details().getByText('main.ts', { exact: true })).toBeVisible();
				await documentTab().click();
				expect(driver.diagnostics.errors).toEqual([]);
			}
			await testInfo.attach('restored-editor-tabs', { body: await page.screenshot(), contentType: 'image/png' });
		});
	});
}
