import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Editor } from '../../../automation/editor.js';
import { expect, test } from '../../../automation/test.js';
import { ashFixtureModel, configureAshModel, createAshModelServer } from '../sessions/ashModelFixture.js';
import { chooseFixtureModel } from '../sessions/chatModelPicker.js';

test.use({ electronUserSettings: { 'screenshot.globalShortcut': false }, useDefaultLanguageServer: false });

test('Chat opens a saved PDF citation and rejects a stale reference in the same editor', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	await application.evaluate(({ app }, directory) => app.setPath('documents', directory), testWorkspace.directory);
	const source = await readFile(testWorkspace.pdfFile);
	const sha = createHash('sha256').update(source).digest('hex');
	const cite = (digest: string) => pathToFileURL(testWorkspace.pdfFile).href + '#page=1&sha256=' + digest + '&rect=240000,375000,560000,500000';
	await using model = createAshModelServer([], `\n\n[Current source](${cite(sha)}) · [Older version](${cite('0'.repeat(64))})`);
	await configureAshModel(model, application, workbench, testWorkspace.directory);
	const page = await workbench.openAgentsWindow(target.kind, 'chat');
	const chat = page.locator('.ash-native-chat-widget:visible');
	await chooseFixtureModel(page, chat, ashFixtureModel.model);
	const editor = new Editor(chat);
	await editor.input.focus();
	await editor.waitForTypeInEditor('Cite the PDF title');
	await editor.input.press('Enter');

	const current = chat.getByText('Current source', { exact: true });
	await current.click();
	const reader = page.locator('.ash-sessions-pdf-preview:visible');
	const hit = reader.locator('.ash-sessions-pdf-stage[data-page-number="1"] .ash-pdf-find-matches .current');
	await expect(hit).toBeInViewport();
	await expect(reader.locator('.ash-sessions-pdf-text-content')).toContainText('Ash PDF');
	expect(await hit.evaluate(el => (el as HTMLElement).style.left)).toBe('24%');
	await expect(reader.getByRole('search')).toBeHidden();
	await testInfo.attach('pdf-chat-citation', { body: await page.screenshot(), contentType: 'image/png' });

	await chat.getByText('Older version', { exact: true }).click();
	await expect(page.getByText(/This reference is for a different PDF version/).first()).toBeVisible();
	await expect(reader.locator('.ash-pdf-find-matches')).toHaveCount(0);
	await current.click();
	await expect(hit).toBeInViewport();
	await expect(page.locator('.ash-sessions-pdf-preview')).toHaveCount(1);
	expect((await readFile(testWorkspace.pdfFile)).equals(source)).toBe(true);
});
