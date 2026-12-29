import type { Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createReview } from './fixtures/review.js';
import { expect, pluginFixture, test } from '../../../automation/test.js';
import { QuickAccess } from '../../../automation/quickaccess.js';

test.use({ electronUserSettings: { 'workbench.locale': 'en', 'comments.openView': 'never' } });

async function addComment(page: Page, text: string): Promise<void> {
	const editor = page.locator('[data-part="editor"] .stanza-editor-input:visible').first();
	await editor.focus();
	await editor.press('ControlOrMeta+Home');
	await editor.press('Shift+ArrowRight');
	await editor.press('ControlOrMeta+k');
	await editor.press('ControlOrMeta+Alt+c');
	const input = page.getByRole('textbox', { name: 'Add comment', exact: true });
	await expect(input).toBeFocused();
	await input.fill(text);
	await input.press('ControlOrMeta+Enter');
	await expect(page.locator('.ash-comment-message')).toContainText(text);
}

test('IDE comments navigate between the workspace panel and editor and survive restart', { tag: ['@electron-app-server'] }, async ({ workbench, reloadWorkbench }) => {
	const page = workbench.page;
	await page.locator('.ash-explorer .ash-tree-row').filter({ hasText: 'main.ts' }).dblclick();
	await addComment(page, 'Verify the selection');
	await workbench.quickaccess.runCommand('workbench.action.showComments');
	const panel = page.locator('.ash-comments-list');
	await expect(panel).toBeVisible();
	await expect(panel).toContainText('Verify the selection');
	await page.locator('.ash-explorer .ash-tree-row').filter({ hasText: 'main.rs' }).dblclick();
	await expect(page.locator('.ash-comment-discussion:visible')).toHaveCount(0);
	await panel.getByRole('button', { name: 'Reply', exact: true }).click();
	const input = page.locator('.ash-comment-form textarea');
	await expect(input).toBeFocused();
	await input.fill('Test reply');
	await input.press('ControlOrMeta+Enter');
	await expect(panel).toContainText('Test reply');
	await workbench.quickaccess.runCommand('workbench.action.toggleCommenting');
	await expect(page.locator('.ash-review-glyph')).toHaveCount(0);
	await panel.locator('.ash-comments-row').click();
	await expect(page.locator('.ash-comment-discussion')).toContainText('Test reply');
	await input.fill('Unsent reply');
	const result = await reloadWorkbench('quit');
	await result.workbench.quickaccess.runCommand('workbench.action.showComments');
	const restored = result.workbench.page.locator('.ash-comments-list');
	await expect(restored).toContainText('Test reply');
	await restored.getByRole('button', { name: 'Reply', exact: true }).click();
	const draft = result.workbench.page.locator('.ash-comment-form textarea');
	await expect(draft).toHaveValue('Unsent reply');
	await expect(draft).toBeFocused();
});

test.describe('Agent Window comments', () => {
	test.use({
		electronUserSettings: {
			'workbench.locale': 'en', 'chat.experimental.agentsWindowEditorComments': true,
			'comments.thread.experimental.style': 'floating', 'comments.openView': 'never',
		}
	});

	test('opens floating comments and reveals a reply from Files', { tag: ['@electron-app-server'] }, async ({ target, workbench }) => {
		const page = await workbench.openAgentsWindow(target.kind, 'code');
		const commands = new QuickAccess(page);
		await commands.runCommand('workbench.action.agentSessions.newFileTab');
		const tree = page.locator('.ash-desktop-auxiliarybar:visible').getByRole('tree');
		await tree.getByRole('treeitem', { name: 'main.ts', exact: true }).dblclick();
		await addComment(page, 'Agent review');
		await expect(page.locator('.ash-review-floating-panel')).toBeVisible();
		await commands.runCommand('workbench.action.showComments');
		const panel = page.locator('.ash-comments-list');
		await expect(panel).toBeVisible();
		await expect(panel).toContainText('Agent review');
		await panel.getByRole('button', { name: 'Reply', exact: true }).click();
		const input = page.locator('.ash-review-floating-panel textarea');
		await expect(input).toBeFocused();
		await input.press('Escape');
		await expect(page.locator('.ash-review-floating-panel')).toHaveCount(0);
		await expect(page.locator('[data-part="editor"] .stanza-editor-input:visible').first()).toBeFocused();
		await commands.runCommand('sessions.comments.askAsh');
		await expect(page.locator('.ash-chat-input-editor:visible .stanza-editor').last()).toContainText('Agent review');
	});
});

test('extension comments route menus, reactions, ranges and disposal to the owning controller', { tag: ['@electron-app-server'] }, async ({ workbench, application, testWorkspace }) => {
	const root = join(testWorkspace.directory, 'comments-extension');
	await mkdir(root);
	await writeFile(join(testWorkspace.directory, 'review.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6" fill="blue"/></svg>');
	await writeFile(join(root, 'plugin.json'), pluginFixture({
		id: 'acme/comments-smoke', version: '1.0.0', displayName: 'Comments smoke', compatibility: { ash: '>=0.1.0' },
		contributions: {
			editorExtensions: [{
				id: 'review', runtime: 'javascript', api: 'ash', entrypoint: 'extension.cjs', runtimeApiVersion: 1,
				activationEvents: [{ type: 'onCommand', id: 'acme.review.start' }], capabilities: ['command', 'dataChannel'],
			}]
		},
		permissions: [{ type: 'directory', access: 'read' }],
	}));
	const titles = { start: 'Start review', reply: 'Post review', create: 'Create review', edit: 'Edit review', save: 'Save review', resolve: 'Resolve review', stop: 'Stop review' };
	const when = 'commentController == verify';
	await writeFile(join(root, 'package.json'), JSON.stringify({
		publisher: 'acme', name: 'comments-smoke', version: '1.0.0', main: 'extension.cjs', engines: { ash: '*' },
		activationEvents: ['onCommand:acme.review.start'],
		contributes: {
			commands: Object.entries(titles).map(([id, title]) => ({ command: 'acme.review.' + id, title })),
			menus: {
				'comments/commentThread/context': [
					{ command: 'acme.review.reply', when: when + ' && !commentThreadIsEmpty' },
					{ command: 'acme.review.create', when: when + ' && commentThreadIsEmpty' },
				],
				'comments/comment/title': [{ command: 'acme.review.edit', when: when + ' && comment == editable' }],
				'comments/comment/context': [{ command: 'acme.review.save', when }],
				'comments/commentThread/title': [{ command: 'acme.review.resolve', when }],
			},
		},
	}));
	await writeFile(join(root, 'extension.cjs'), `
const v = require('@ash/sdk');
exports.activate = context => {
	const review = (${createReview.toString()})(v, v.Uri.joinPath(v.workspace.workspaceFolders[0].uri, 'main.ts'));
	context.subscriptions.push(review.controller, v.commands.register('acme.review.start', () => {}),
		v.commands.register('acme.review.create', review.reply),
		v.commands.register('acme.review.stop', () => review.controller.dispose()));
	for (const name of ['reply', 'edit', 'save', 'resolve']) {
		context.subscriptions.push(v.commands.register('acme.review.' + name, review[name]));
	}
};`);
	const page = workbench.page;
	await page.locator('.ash-explorer .ash-tree-row').filter({ hasText: 'main.ts' }).dblclick();
	await expect(page.getByRole('textbox', { name: 'main.ts' })).toBeFocused();
	await workbench.quickaccess.runCommand('ash.extensions.installLocal');
	const installation = page.getByRole('dialog', { name: 'Install extension from workspace', exact: true });
	await installation.getByRole('textbox').fill('comments-extension');
	const installed = await workbench.dialogs.expectMessage(application, 'Information', () => installation.getByRole('textbox').press('Enter'));
	expect(installed.message).toContain('Installed acme/comments-smoke 1.0.0');
	await workbench.quickaccess.runCommand('ash.extensions.manageLocal');
	await page.getByRole('option').filter({ has: page.getByText('Comments smoke', { exact: true }) }).click();
	const extension = page.locator('.ash-extension-editor:visible');
	await extension.getByRole('switch').press('Space');
	await expect(extension.getByRole('switch')).toBeChecked();
	await workbench.dialogs.confirm(application, 'Comments smoke', 'Grant permissions', () => extension.getByRole('button', { name: 'Grant permissions' }).click());
	await expect(extension.getByRole('button', { name: 'Revoke permissions' })).toBeVisible();
	await page.getByRole('tab', { name: /main\.ts/ }).click();
	await expect(page.getByRole('textbox', { name: 'main.ts' })).toBeFocused();
	await workbench.quickaccess.runCommand('acme.review.start');
	const discussion = page.locator('.ash-comment-discussion').filter({ hasText: 'Ada' });
	await expect(discussion.locator('.ash-comment-message strong')).toHaveText('Shared review');
	await expect(discussion.locator('.ash-comment-form')).toContainText('Reviewer');
	await expect(discussion.locator('.ash-comment-message small img')).toBeVisible();
	await expect(discussion.locator('.ash-comment-form small img')).toBeVisible();
	const reaction = discussion.getByRole('button', { name: 'Like', exact: true });
	await expect(reaction.locator('img')).toBeVisible();
	await reaction.click();
	await expect(discussion.getByRole('button', { name: 'Like 1' })).toHaveAttribute('aria-pressed', 'true');
	await discussion.getByRole('button', { name: titles.edit }).click();
	const editing = discussion.getByRole('textbox', { name: 'Edit comment' });
	await expect(editing).toHaveValue('**Shared review**');
	await editing.fill('**Updated review**');
	await discussion.getByRole('button', { name: titles.save }).click();
	await expect(discussion.locator('.ash-comment-message strong')).toHaveText('Updated review');
	const reply = discussion.getByPlaceholder('Reply here');
	await reply.fill('Verified reply');
	await reply.press('ControlOrMeta+Enter');
	await expect(discussion).toContainText('Verified reply');
	await discussion.getByRole('button', { name: titles.resolve }).click();
	const marker = page.getByRole('button', { name: 'Open comments on line 1', exact: true });
	await expect(marker).toHaveAttribute('aria-expanded', 'false');
	await marker.click();
	await expect(discussion).toContainText('Completed review');
	await expect(reply).toHaveCount(0);
	await page.getByRole('button', { name: 'Start new discussion' }).click();
	await page.getByRole('textbox', { name: 'Add comment', exact: true }).fill('File review');
	await expect(page.getByRole('button', { name: titles.create, exact: true })).toBeEnabled();
	await page.getByRole('button', { name: 'Comment on file with Create review' }).click();
	await expect(page.locator('.ash-comment-discussion').filter({ hasText: 'File review' })).toBeVisible();
	await page.getByRole('button', { name: 'Start new discussion' }).click();
	await page.getByRole('textbox', { name: 'Add comment', exact: true }).fill('Line review');
	await page.getByRole('button', { name: titles.create, exact: true }).click();
	await expect(page.locator('.ash-comment-discussion').filter({ hasText: 'Line review' })).toBeVisible();
	await workbench.quickaccess.runCommand('acme.review.stop');
	await expect(page.locator('.ash-comment-discussion')).toHaveCount(0);
});
