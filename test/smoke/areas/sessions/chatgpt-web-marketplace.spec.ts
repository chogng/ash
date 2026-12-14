import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { Workbench } from '../../../automation/workbench.js';
import { SignedExtensionRegistry } from '../../../automation/extensionRegistry.js';
import { expect, test as base } from '../../../automation/test.js';

const distribution = process.env.ASH_CHATGPT_WEB_DISTRIBUTION;
const trustedRoot = process.env.ASH_CHATGPT_WEB_TRUSTED_ROOT;
const test = base.extend({
	backendFixture: async ({ testWorkspace }, use) => {
		if (!distribution || !trustedRoot) throw new Error('Provide a signed ChatGPT Web distribution and its trusted root.');
		const registry = await SignedExtensionRegistry.createEditor(join(testWorkspace.directory, 'chatgpt-registry'),
			distribution, trustedRoot, 'marketplace.chatgpt-web@ash', ['marketplace', 'ash']);
		try { await use(registry); } finally { await registry.close(); }
	},
});
test.skip(!distribution || !trustedRoot || process.platform === 'win32', 'Supply ASH_CHATGPT_WEB_DISTRIBUTION and ASH_CHATGPT_WEB_TRUSTED_ROOT on a host with Node shebang support.');
test.use({ electronUserSettings: { 'window.startupWindow': 'ide', 'workbench.locale': 'en' } });

const newChat = (page: Page) => page.locator('[data-action-id="sessions.newSession"] button');
const customize = (page: Page) => page.locator('[data-action-id="sessions.open.customize"] button');
const details = (page: Page) => page.locator('.ash-customize-resource-details:visible');
const project = (page: Page) => page.getByText('Research archive', { exact: true }).filter({ visible: true }).first();
const native = (page: Page) => page.getByText('ChatGPT (Experimental)', { exact: true });
const liveChat = (page: Page) => page.getByText('New Chat with ChatGPT Web', { exact: true });
const startSync = (page: Page) => page.getByText('Start syncing ChatGPT Web', { exact: true });
const stopSync = (page: Page) => page.getByText('Stop syncing ChatGPT Web', { exact: true });
const website = (page: Page) => page.getByText('Open ChatGPT Web', { exact: true });
const importHistory = (page: Page) => page.getByText('Import ChatGPT Web history…', { exact: true });

async function expectUninstalled(page: Page) {
	await expect(page.locator('.ash-native-chat-widget:visible')).toBeVisible();
	await expect(project(page)).toHaveCount(0);
	await newChat(page).click({ button: 'right' });
	await expect(native(page)).toHaveCount(0);
	await expect(liveChat(page)).toHaveCount(0);
	await expect(startSync(page)).toHaveCount(0);
	await expect(stopSync(page)).toHaveCount(0);
	await expect(website(page)).toHaveCount(0);
	await expect(importHistory(page)).toHaveCount(0);
	await page.keyboard.press('Escape');
}

async function openArchive(page: Page) {
	await expect(project(page)).toBeVisible();
	const row = page.getByText('Imported conversation', { exact: true }).filter({ visible: true }).first();
	if (!await row.isVisible()) await project(page).click();
	await row.click();
	const widget = page.locator('.ash-extension-chat-widget:visible');
	await expect(widget).toContainText('Selected reply');
	await expect(widget).not.toContainText('Other branch');
	await expect(widget.locator('.ash-chat-input-part:visible')).toHaveCount(0);
	return widget;
}

test('Marketplace ChatGPT Web syncs in a temporary tab and removes live and archive actions on uninstall', { tag: '@electron-app-server' }, async ({ application, workbench, target, backendFixture }) => {
	const registry = backendFixture as SignedExtensionRegistry;
	let page = await workbench.openAgentsWindow(target.kind, 'chat');
	await expectUninstalled(page);
	await customize(page).click();
	await page.locator('.ash-customize').getByRole('tab', { name: 'Discover', exact: true }).click();
	await page.locator('.ash-customize').locator('.ash-segmented-control').getByRole('button', { name: 'Plugins', exact: true }).click();
	await page.locator('.ash-customize').getByRole('button', { name: 'ChatGPT Web', exact: true }).click();
	await details(page).getByRole('button', { name: 'Install', exact: true }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Install', exact: true }).click();
	await expect.poll(() => registry.installations()).toMatchObject([{ package: { id: registry.packageId, version: '1.1.0' }, state: 'installed' }]);
	await expect(details(page).getByRole('button', { name: 'More Actions', exact: true })).toBeVisible();

	await newChat(page).click();
	await newChat(page).click({ button: 'right' });
	await expect(native(page)).toHaveCount(0);
	await expect(liveChat(page)).toBeVisible();
	// The signed provider advertises sync support on its first successful list.
	// The context menu is a snapshot and must be reopened after discovery.
	await expect.poll(async () => {
		if (await startSync(page).isVisible()) return true;
		await page.keyboard.press('Escape');
		await newChat(page).click({ button: 'right' });
		return startSync(page).isVisible();
	}).toBe(true);
	await website(page).click();
	await expect(page.getByRole('dialog')).toContainText('https://chatgpt.com/');
	await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

	const id = 'd9b835b8-09e4-4865-a983-9e16c59de565';
	const message = (parent: string, role: string, text: string) => ({ parent, message: { author: { role }, content: { content_type: 'text', parts: [text] } } });
	const data = [{
		id, title: 'Imported conversation', project: { id: 'p1', name: 'Research archive' }, update_time: 1731000000,
		current_node: 'answer', mapping: {
			root: { parent: null }, question: message('root', 'user', 'Question'),
			first: message('question', 'assistant', 'Other branch'), answer: message('question', 'assistant', 'Selected reply'),
		},
	}];
	await newChat(page).click({ button: 'right' });
	const chooser = page.waitForEvent('filechooser');
	await importHistory(page).click();
	await (await chooser).setFiles([{ name: 'conversations.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) }]);
	await page.getByRole('dialog').getByRole('button', { name: 'Import', exact: true }).click();
	const widget = await openArchive(page);
	await widget.getByRole('button', { name: 'Open ChatGPT Web', exact: true }).click();
	const original = 'https://chatgpt.com/c/' + id;
	await expect(page.getByRole('dialog')).toContainText(original);
	// Exercise the embedded browser with a local response in the isolated test profile.
	if (!('windows' in application)) throw new Error('Expected Electron');
	await application.evaluate(({ app, session, webContents }, originalUrl) => {
		const serve = (profile: Electron.Session) => {
			profile.protocol.handle('https', request => {
				const headers = { 'Content-Type': 'text/html' };
				if (request.url === originalUrl) return new Response('<title>Original conversation fixture</title>', { headers });
				const url = new URL(request.url);
				if (url.origin !== 'https://chatgpt.com') return Response.error();
				const project = '/g/g-p-123-lab';
				const existing = url.pathname.endsWith('/c/abc');
				return new Response(`<!doctype html><title>Lab</title>
				<button data-testid="accounts-profile-button" hidden>Test user</button>
				<nav><a href="${project}/project">Lab project</a><a href="${project}/c/abc">Lab conversation</a>
				<a href="https://example.org/c/unsafe">External link</a><a href="/c/bad" hidden>Hidden</a></nav>
				<main>${url.pathname.endsWith('/project') ? '<a href="/g/g-p-123-lab/c/older">Older conversation</a>' : ''}${existing ? '<div data-message-author-role="assistant" data-message-id="a"><p class="markdown">Website history</p></div>' : ''}</main>
				<div contenteditable="true" id="prompt-textarea"></div>
				<button data-testid="send-button">Send</button><button data-testid="stop-button" hidden>Stop</button>
				<script>
					// A new document can render its shell before the signed-in account.
					setTimeout(() => document.querySelector('[data-testid=accounts-profile-button]').hidden = false, 200);
					const send = document.querySelector('[data-testid=send-button]');
					const stopButton = document.querySelector('[data-testid=stop-button]');
					const editor = document.querySelector('#prompt-textarea');
					let serial = 0;
					function add(role,text) {
						const node = document.createElement('div');
						node.dataset.messageAuthorRole = role;
						node.dataset.messageId = 'message-' + ++serial;
						node.textContent = text;
						document.querySelector('main').append(node);
						return node;
					}
					send.onclick = () => {
						const text = editor.innerText;
						editor.textContent = '';
						if (!location.pathname.includes('/c/')) history.pushState({},'',location.pathname.includes('/project') ? '${project}/c/new' : '/c/new');
						add('user',text);
						const reply = add('assistant','First token');
						stopButton.hidden = false;
						const timer = setTimeout(() => {
							reply.textContent = 'Answer to ' + text;
							stopButton.hidden = true;
							if (text === 'Ash test') setTimeout(() => add('user','Typed in the browser'), 3000);
						}, 1100);
						stopButton.onclick = () => { clearTimeout(timer); stopButton.hidden = true; reply.textContent = 'Stopped'; };
					};
				</script>`, { headers });
			});
		};
		for (const profile of new Set([session.defaultSession, ...webContents.getAllWebContents().map(view => view.session)])) serve(profile);
		app.on('session-created', serve);
	}, original);
	await page.getByRole('dialog').getByRole('button', { name: 'Open in Ash', exact: true }).click();
	await expect.poll(() => application.evaluate(({ webContents }) =>
		webContents.getAllWebContents().find(view => view.getTitle() === 'Original conversation fixture')?.getURL())).toBe(original);

	page = await workbench.reopenAgentsWindow(application, page);
	await openArchive(page);
	// Check the isolated local page before typing anything into the composer.
	const liveTabs = () => application.evaluate(({ webContents }) =>
		webContents.getAllWebContents().filter(view => view.getTitle() === 'Lab').length);
	await newChat(page).click({ button: 'right' });
	await startSync(page).click();
	await expect(page.getByRole('dialog')).toContainText('https://chatgpt.com');
	await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
	expect(await liveTabs()).toBe(0);
	const group = page.getByText('Lab project', { exact: true }).filter({ visible: true }).first();
	await newChat(page).click({ button: 'right' });
	await startSync(page).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Allow sync', exact: true }).click();
	await expect.poll(liveTabs).toBe(1);
	await expect(group).toBeVisible({ timeout: 30000 });
	const row = page.getByText('Lab conversation', { exact: true }).filter({ visible: true }).first();
	if (!await row.isVisible()) await group.click();
	await expect(page.getByText('External link', { exact: true })).toHaveCount(0);
	await expect(page.getByText('Hidden', { exact: true })).toHaveCount(0);
	await page.getByText('Load more chats', { exact: true }).click();
	await expect(page.getByText('Older conversation', { exact: true })).toBeVisible();
	await row.click();
	const chat = page.locator('.ash-extension-chat-widget:visible');
	await expect(chat).toContainText('Website history');
	await chat.locator('.stanza-editor-input').first().focus();
	await page.keyboard.type('Ash test');
	await page.keyboard.press('Enter');
	await expect(chat).toContainText('First token');
	await expect(chat).toContainText('Answer to Ash test');
	await expect(chat).not.toContainText('First token');
	await expect(chat).toContainText('Typed in the browser');
	await newChat(page).click({ button: 'right' });
	await stopSync(page).click();
	await expect.poll(liveTabs).toBe(0);
	await expect(group).toHaveCount(0);
	await openArchive(page);
	await newChat(page).click({ button: 'right' });
	await startSync(page).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Allow sync', exact: true }).click();
	await expect.poll(liveTabs).toBe(1);
	await expect(group).toBeVisible({ timeout: 30000 });
	await newChat(page).click({ button: 'right' });
	await liveChat(page).click();
	await chat.locator('.stanza-editor-input').first().focus();
	await page.keyboard.type('New chat');
	await page.keyboard.press('Enter');
	await expect(chat).toContainText('Answer to New chat');
	await expect.poll(() => application.evaluate(({ webContents }) =>
		webContents.getAllWebContents().find(view => view.getTitle() === 'Lab')?.getURL())).toBe('https://chatgpt.com/c/new');
	for (const close of ['tab', 'page']) {
		if (close === 'tab') {
			await page.getByRole('button', { name: 'Close Lab', exact: true }).click();
		} else {
			// The native page can disappear independently of an editor action.
			await application.evaluate(({ webContents }) => {
				webContents.getAllWebContents().find(view => view.getTitle() === 'Lab')!.close();
			});
		}
		await expect.poll(liveTabs).toBe(0);
		await expect(group).toHaveCount(0);
		await newChat(page).click({ button: 'right' });
		await startSync(page).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Allow sync', exact: true }).click();
		await expect.poll(liveTabs).toBe(1);
		await expect(group).toBeVisible({ timeout: 30000 });
	}
	await new Workbench(page).quickaccess.runCommand('ash.extensions.manageLocal');
	await page.locator('.ash-customize-row').filter({ hasText: 'ChatGPT Web' }).first().click();
	await details(page).getByRole('button', { name: 'More Actions', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Uninstall', exact: true }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Uninstall', exact: true }).click();
	await expect(details(page).getByRole('button', { name: 'Install', exact: true })).toBeVisible();
	await newChat(page).click();
	await expectUninstalled(page);
	await expect(page.getByText('Lab project', { exact: true })).toHaveCount(0);
	await expect.poll(liveTabs).toBe(0);
});
