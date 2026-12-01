import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { DEVELOPMENT_DIR_PERMISSIONS } from '../../../../src/ash/platform/workspace/common/workspaceTrust.js';
import { StorageScope } from '../../../../src/ash/platform/storage/common/storage.js';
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

test('Closing sessions releases empty editor groups and retains an unsaved tab', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }) => {
	const page = await workbench.openAgentsWindow(target.kind);
	const connection = await connectProfile(application, undefined, testWorkspace.directory, page);
	const sessions: { title: string; threadId: string; }[] = [];
	try {
		for (const title of ['Retained document', 'First empty session', 'Second empty session']) {
			const { session } = await connection.client.request(APP_SERVER_METHODS['session/create'], {
				commandId: randomUUID(), kind: 'code', title, agent: { type: 'default' },
				executionTarget: { type: 'local', root: testWorkspace.directory },
			});
			sessions.push({ title, threadId: session.threads[0]!.threadId });
		}
	} finally {
		await connection.close();
	}

	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	const commands = new QuickAccess(page);
	const chat = page.locator('.ash-sessions-chat-slot.active:visible .ash-chat');
	const groups = page.locator('[data-part="editor"] .ash-editor-group');
	const document = new Editor(page.locator('[data-editor-tool="files"] .ash-editor-group:visible'));
	const open = async (session: (typeof sessions)[number]): Promise<void> => {
		await page.locator('.ash-sessions-list-item').filter({ hasText: session.title }).click();
		await expect(chat).toHaveAttribute('data-thread-id', session.threadId);
	};
	const close = async (): Promise<string> => {
		await commands.runCommand('sessionsViewPane.closeSession');
		await expect(chat).toHaveAttribute('data-untitled-session-id', /.+/u);
		return (await chat.getAttribute('data-untitled-session-id'))!;
	};

	await open(sessions[0]!);
	await commands.runCommand('workbench.action.files.newUntitledFile');
	await document.waitForEditorFocus();
	await page.keyboard.insertText('Keep this unsaved content');
	await expect(document.lines).toContainText('Keep this unsaved content');
	const documentInput = await document.input.elementHandle();
	try {
		await open(sessions[1]!);
		await expect(document.lines.filter({ hasText: 'Keep this unsaved content' })).toHaveCount(0);
		await open(sessions[2]!);
		let fallback = await close();
		const count = await groups.count();
		const retired: string[] = [];

		for (let cycle = 0; cycle < 8; cycle++) {
			retired.push(fallback);
			await open(sessions[1]!);
			await open(sessions[2]!);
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
		await open(sessions[0]!);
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
			const details = page.locator('[data-editor-tool="files"] .ash-desktop-auxiliarybar');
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
			const files = () => page.locator('[data-editor-tool="files"]');
			const groups = () => files().locator('.ash-editor-group:not(.ash-code-page-group):visible');
			const details = () => files().locator('.ash-desktop-auxiliarybar');
			const filesTab = () => page.getByRole('tab', { name: locale === 'en' ? 'Files' : '文件', exact: true });
			const documentTab = () => page.getByRole('tab', { name: 'main.ts', exact: true });
			const projectPicker = page.locator('.ash-sessions-chat-slot.active .ash-sessions-workspace-picker');
			await expect(projectPicker).toHaveText(locale === 'en' ? 'Choose project' : '选择项目');
			await expect(filesTab()).toHaveCount(0);
			await projectPicker.click();
			await page.getByRole('menuitemradio', { name, exact: true }).click();
			await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
			await expect(details()).toBeVisible();
			await details().getByText('main.ts', { exact: true }).dblclick();
			await expect(documentTab()).toHaveAttribute('aria-selected', 'true');
			for (let reopen = 0; reopen < 2; reopen++) {
				page = await workbench.reopenAgentsWindow(application, page);
				await expect(groups()).toHaveCount(1);
				await expect(documentTab()).toHaveAttribute('aria-selected', 'true');
				await expect(files().locator('.stanza-editor-document:visible')).toContainText('const value = 1;');
				await filesTab().click();
				await expect(details().getByText('main.ts', { exact: true })).toBeVisible();
				await documentTab().click();
				expect(driver.diagnostics.errors).toEqual([]);
			}
			await testInfo.attach('restored-editor-tabs', { body: await page.screenshot(), contentType: 'image/png' });
		});
	});
}
