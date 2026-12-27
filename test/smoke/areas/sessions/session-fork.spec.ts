import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '../../../automation/test.js';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { connectProfile } from './sessionProfileFixture.js';

test.use({ gitRepository: true });

test('Chat row Fork branches the chat directly and works again on a branch shortcut', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
	const { client, close } = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
			commandId: 'chat-fork-source', access: 'profile', title: 'Chat source', agent: { type: 'default' }, executionTarget: null,
		});
		const { sessionId } = session;
		const root = session.threads[0]!.threadId;
		const page = await workbench.openAgentsWindow(target.kind, 'chat');
		const sidebar = page.locator('[data-part="sidebar"] .ash-chat-navigation-list');
		const row = sidebar.locator(`[data-item="ash:${sessionId}"]`);
		const title = row.getByRole('button', { name: 'Chat source', exact: true });
		const more = row.getByRole('button', { name: 'More actions', exact: true });
		const active = page.locator('.ash-native-chat-widget .ash-chat');
		const fork = page.getByRole('menuitem', { name: 'Fork', exact: true });
		await title.click();
		await expect(active).toHaveAttribute('data-thread-id', root);
		await more.click();
		const moreX = (await more.boundingBox())!.x;
		await fork.hover();
		await expect(fork).not.toHaveAttribute('aria-haspopup', 'menu');
		await expect(page.getByRole('menuitem', { name: /Branch chat/ })).toHaveCount(0);
		const box = (await row.boundingBox())!;
		const lastItem = (await page.getByRole('menuitem', { name: 'Delete', exact: true }).boundingBox())!;
		await page.screenshot({
			path: testInfo.outputPath('chat-fork-menu.png'), clip: {
				x: 0, y: box.y - 32, width: box.x + box.width + 32, height: lastItem.y + lastItem.height - box.y + 62,
			}
		});
		await fork.click();
		await expect(active).not.toHaveAttribute('data-thread-id', root);
		await expect(active).toHaveAttribute('data-thread-id', /.+/);
		const child = (await active.getAttribute('data-thread-id'))!;
		const read = (threadId: string) => client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId });
		expect((await read(child)).thread.origin).toMatchObject({ type: 'fork', parentThreadId: root });
		const branch = sidebar.getByRole('button', { name: 'Forked: Chat source', exact: true });
		const toggle = row.getByRole('button', { name: /^(Expand|Collapse) branches$/ });
		await expect(branch).toBeVisible();
		await row.hover();
		expect((await more.boundingBox())!.x).toBe(moreX);
		const arrow = (await toggle.boundingBox())!;
		expect(arrow.x + arrow.width).toBeLessThanOrEqual(moreX);
		await toggle.click();
		await expect(branch).toBeHidden();
		expect((await more.boundingBox())!.x).toBe(moreX);
		await more.click();
		await expect(fork).toBeVisible();
		await expect(page.getByRole('menuitem', { name: 'Expand branches' })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await title.press('ArrowRight');
		await expect(branch).toBeVisible();
		await title.click();
		await expect(active).toHaveAttribute('data-thread-id', root);
		await branch.press('Shift+F10');
		await fork.click();
		await expect(active).not.toHaveAttribute('data-thread-id', root);
		await expect(active).toHaveAttribute('data-thread-id', /.+/);
		const nested = (await read((await active.getAttribute('data-thread-id'))!)).thread;
		expect(nested.origin).toMatchObject({ type: 'fork', parentThreadId: child });
	} finally {
		await close();
	}
});

test('Code row Fork opens a child chat or an independent session in a new Git worktree', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ application, target, workbench, webAppServer, testWorkspace }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	if (target.kind === 'browser') await page.setViewportSize({ width: 1440, height: 960 });
	const { client, close } = await connectProfile(application, webAppServer, testWorkspace.directory, page);
	try {
		const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
			commandId: 'fork-source', access: 'workspace', title: 'Fork source', agent: { type: 'default' },
			executionTarget: { type: 'local', root: testWorkspace.directory },
		});
		const root = session.threads[0]!.threadId;
		const read = (sessionId: string, threadId: string) => client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId });
		const source = await read(session.sessionId, root);
		const row = page.locator(`[data-item="session:${session.sessionId}"]`).first();
		const title = row.locator('.ash-sessions-list-item');
		const active = page.locator('.ash-sessions-chat-slot.active:visible .ash-chat');
		const menuItem = (name: string) => page.getByRole('menuitem', { name, exact: true });
		await title.click();
		await expect(active).toHaveAttribute('data-thread-id', root);
		await row.getByRole('button', { name: 'More actions', exact: true }).click();
		await menuItem('Fork').hover();
		await expect(menuItem('Branch chat in a new worktree')).toBeEnabled();
		await menuItem('Branch chat').hover();
		const box = (await row.boundingBox())!;
		const submenu = (await menuItem('Branch chat in a new worktree').boundingBox())!;
		const lastItem = (await menuItem('Delete').boundingBox())!;
		await page.screenshot({
			path: testInfo.outputPath('fork-menu.png'), clip: {
				x: 0, y: box.y - 32, width: submenu.x + submenu.width + 32, height: lastItem.y + lastItem.height - box.y + 62,
			}
		});
		await menuItem('Branch chat').click();
		await expect(active).not.toHaveAttribute('data-thread-id', root);
		await expect(active).toHaveAttribute('data-thread-id', /.+/);
		await expect(active).toHaveAttribute('data-session-id', session.sessionId);
		const child = await read(session.sessionId, (await active.getAttribute('data-thread-id'))!);
		expect(child.thread.origin).toMatchObject({ type: 'fork', parentThreadId: root });
		expect(child.directory).toEqual(source.directory);
		if (!source.directory || !child.directory) throw new Error('Expected a shared working directory');
		await writeFile(join(child.directory.root, 'shared.txt'), 'written from the branch');
		expect(await readFile(join(source.directory.root, 'shared.txt'), 'utf8')).toBe('written from the branch');
		await title.press('Shift+F10');
		await menuItem('Fork').hover();
		await menuItem('Branch chat in a new worktree').click();
		await expect(active).not.toHaveAttribute('data-session-id', session.sessionId);
		await expect(active).toHaveAttribute('data-session-id', /.+/);
		const fork = await read((await active.getAttribute('data-session-id'))!, (await active.getAttribute('data-thread-id'))!);
		expect(fork.thread.origin).toMatchObject({ type: 'fork', parentThreadId: root });
		if (!fork.directory) throw new Error('Expected a new working directory');
		expect(fork.directory.root).not.toBe(source.directory.root);
		const commonDir = async (cwd: string) => (await promisify(execFile)('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd })).stdout.trim();
		expect(await commonDir(fork.directory.root)).toBe(await commonDir(source.directory.root));
	} finally {
		await close();
	}
});
