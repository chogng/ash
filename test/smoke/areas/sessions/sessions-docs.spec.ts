import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { openArtifactExportMenu } from '../../../automation/artifacts.js';
import { expect, test } from '../../../automation/test.js';
import { QuickAccess } from '../../../automation/quickaccess.js';

test('Docs comment focus keeps the outer window layout fixed', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await new QuickAccess(page).runCommand('workbench.action.document.new');
	const docs = page.locator('.ash-docs-workspace:visible');
	const body = docs.getByRole('textbox', { name: 'Document body', exact: true });
	await body.click();
	await page.keyboard.insertText('Layout reference');
	await body.press('ControlOrMeta+a');
	const before = await docs.boundingBox();
	await page.evaluate(() => {
		const shifts: number[][] = [];
		(window as unknown as { layoutScrollShifts: number[][]; }).layoutScrollShifts = shifts;
		document.addEventListener('scroll', event => {
			const target = event.target;
			if (target instanceof HTMLElement && target.matches('.ash-grid, .ash-workbench-editor') && (target.scrollLeft || target.scrollTop))
				shifts.push([target.scrollLeft, target.scrollTop]);
		}, true);
	});
	await docs.getByRole('toolbar', { name: 'Selection formatting', exact: true }).getByRole('button', { name: 'Add comment', exact: true }).click();
	const popup = page.getByRole('dialog', { name: 'Comments', exact: true });
	const input = popup.getByRole('textbox', { name: 'Comment text', exact: true });
	await expect(input).toBeFocused();
	await expect(docs.getByRole('complementary', { name: 'Comments', exact: true })).toHaveCount(0);
	expect(await docs.boundingBox()).toEqual(before);
	await page.screenshot({ path: testInfo.outputPath('docs-floating-comment.png') });
	await input.fill('Review layout');
	await input.press('Enter');
	await expect(popup).toBeHidden();
	const mark = body.locator('[data-comment-id]').first();
	await mark.click();
	await expect(popup.locator('article p')).toHaveText('Review layout');
	await input.fill('Unsent reply');
	await input.press('Escape');
	await expect(popup).toBeHidden();
	await mark.click();
	await expect(input).toHaveValue('Unsent reply');
	await popup.getByRole('button', { name: 'Resolve thread', exact: true }).click();
	await expect(body).toBeFocused();
	expect(await docs.boundingBox()).toEqual(before);
	expect(await page.locator('.ash-grid, .ash-workbench-editor').evaluateAll(elements =>
		elements.filter(element => element.scrollLeft || element.scrollTop).map(element => [element.className, element.scrollLeft, element.scrollTop]),
	)).toEqual([]);
	expect(await page.evaluate(() => (window as unknown as { layoutScrollShifts: number[][]; }).layoutScrollShifts)).toEqual([]);
});

test('Docs opens the selection comment composer in Simplified Chinese', { tag: ['@electron-ui'] }, async ({ target, workbench, restartWorkbench }, testInfo) => {
	await workbench.quickaccess.runCommand('workbench.action.configureLocale');
	const language = workbench.page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
	await language.fill('简体中文');
	await language.press('Enter');
	({ workbench } = await restartWorkbench());
	const page = await workbench.openAgentsWindow(target.kind);
	await new QuickAccess(page).runCommand('workbench.action.document.new');
	const doc = page.locator('.ash-docs-workspace:visible');
	const body = doc.getByRole('textbox', { name: '文档正文', exact: true });
	await body.click();
	await page.keyboard.insertText('文档选区');
	await body.press('ControlOrMeta+a');
	await doc.getByRole('toolbar', { name: '选区格式', exact: true }).getByRole('button', { name: '添加评论', exact: true }).click();
	const popup = page.getByRole('dialog', { name: '评论', exact: true });
	const input = popup.getByRole('textbox', { name: '评论内容', exact: true });
	await expect(input).toBeFocused();
	await expect(input).toHaveAttribute('placeholder', '撰写评论…');
	await input.press('Escape');
	await expect(body).toBeFocused();
	await body.press('ControlOrMeta+Alt+m');
	await input.fill('Review layout');
	await input.press('Enter');
	await body.locator('[data-comment-id]').first().click();
	await expect(popup.locator('article .ash-comment-avatar')).toBeVisible();
	await expect(popup.locator('.ash-comment-composer .ash-comment-avatar')).toBeVisible();
	await expect(popup.locator('.ash-comment-author')).toBeVisible();
	await popup.screenshot({ path: testInfo.outputPath('docs-comment-zh-CN.png') });
});

for (const locale of ['en', 'zh-CN'] as const) {
	test(`Artifacts Docs opens the built-in editor and keeps DOCX drafts (${locale})`, { tag: locale === 'en' ? ['@electron-ui', '@browser-ui', '@electron-app-server'] : ['@electron-ui'] }, async ({ target, workbench, application, testWorkspace, restartWorkbench }, testInfo) => {
		if (locale === 'zh-CN') {
			await workbench.quickaccess.runCommand('workbench.action.configureLocale');
			const input = workbench.page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
			await input.fill('简体中文');
			await input.press('Enter');
			({ workbench } = await restartWorkbench());
		}
		await workbench.quickaccess.open('>workbench.action.document.new');
		await expect(workbench.quickaccess.element.locator('.ash-quick-pick-row-description').getByText('workbench.action.document.new', { exact: true })).toHaveCount(0);
		await workbench.quickaccess.close();
		const page = await workbench.openAgentsWindow(target.kind);
		await page.setViewportSize({ width: 1440, height: 860 });
		const quick = new QuickAccess(page);
		await quick.open('>workbench.action.document.new');
		await expect(quick.element.locator('.ash-quick-pick-row-description').getByText('workbench.action.document.new', { exact: true })).toHaveCount(1);
		await quick.close();
		const navigation = page.locator('.ash-sessions-activity-content');
		const artifacts = navigation.getByRole('button', { name: locale === 'en' ? 'Your library' : '资源库', exact: true });
		await artifacts.click();
		await expect(artifacts).toHaveAttribute('aria-current', 'page');
		await expect(artifacts.locator('.ash-icon-library')).toBeVisible();
		await quick.runCommand('workbench.action.document.new');
		const docs = page.locator('[data-editor-tool="artifacts"] .ash-docs-workspace:visible');
		const row = page.locator('[data-editor-tool="artifacts"] .ash-editor-group-header:has(.ash-artifact-editor-header:visible)');
		const header = row.locator('.ash-artifact-editor-header:visible');
		const toolbar = header.getByRole('toolbar', { name: locale === 'en' ? 'Docs actions' : 'Docs 操作' });
		await expect(toolbar).toBeVisible();
		const editor = page.locator('[data-part="editor"]');
		const sessions = page.locator('[data-part="sessions"]');
		for (const pane of [sessions, editor]) {
			await expect(pane).toBeVisible();
			await expect(pane).toHaveCSS('border-radius', '0px');
		}
		const editorBounds = (await editor.boundingBox())!;
		const chatBounds = (await sessions.boundingBox())!;
		expect(chatBounds.x + chatBounds.width).toBeCloseTo(editorBounds.x, 0);
		const activeTab = page.locator('[data-part="titlebar"]').getByRole('tab', { selected: true });
		await expect(activeTab).toHaveText(locale === 'en' ? 'Untitled.docx' : '未命名.docx');
		await expect.poll(async () => (await row.boundingBox())!.x).toBeCloseTo(editorBounds.x, 0);
		await expect(page.locator('[data-part="auxiliarybar"]')).toBeHidden();
		await expect(docs).toHaveAttribute('data-docs-format', 'docx');
		await expect(docs.locator('.stanza-arkdown-prose')).toHaveAttribute('data-arkdown-engine', 'wasm');
		await page.screenshot({ path: testInfo.outputPath(`docs-editor-${locale}.png`) });
		const paragraph = docs.locator('.stanza-arkdown-prose').first();
		await paragraph.click();
		await page.keyboard.insertText('Retained Docs draft');
		await expect(paragraph).toHaveText('Retained Docs draft');
		const viewport = page.viewportSize();
		if (target.kind === 'browser' && viewport) {
			await page.setViewportSize({ width: 900, height: viewport.height });
			await expect(toolbar).toBeInViewport();
			expect(await header.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
			await page.setViewportSize(viewport);
		}
		const sidePanel = page.locator('[data-part="titlebar"]').getByRole('button', { name: locale === 'en' ? 'Toggle Side Panel' : '切换侧面板', exact: true });
		await sidePanel.press('Enter');
		await expect(sessions).toBeVisible();
		await expect(editor).toBeHidden();
		await expect(sidePanel).toHaveAttribute('aria-pressed', 'false');
		await sidePanel.press('Enter');
		await expect(paragraph).toHaveText('Retained Docs draft');
		await expect(sidePanel).toHaveAttribute('aria-pressed', 'true');
		await sidePanel.press('Enter');
		await artifacts.press('Enter');
		await expect(page.locator('.ash-library-home')).toBeVisible();
		await expect(sessions).toBeHidden();
		await expect(editor).toBeVisible();
		await page.locator('.ash-artifacts-card.docs:not([data-artifact-example])').filter({ hasText: locale === 'en' ? 'Untitled' : '未命名' }).first().click();
		await expect(paragraph).toHaveText('Retained Docs draft');
		if (locale === 'en' && target.appServerMode === 'required' && 'windows' in application) {
			const workspace = await realpath(testWorkspace.directory);
			const copy = join(workspace, 'exported-docs.md');
			await application.evaluate(({ dialog }, filePath) => {
				dialog.showSaveDialog = async () => ({ canceled: false, filePath });
			}, copy);
			const draftTitle = await activeTab.textContent();
			await openArtifactExportMenu(page);
			await page.getByRole('menuitem', { name: 'Markdown file (.md)', exact: true }).click();
			await expect.poll(() => readFile(copy, 'utf8').catch(() => '')).toContain('Retained Docs draft');
			await expect(activeTab).toHaveText(draftTitle!);
			const output = join(workspace, 'retained-docs.docx');
			await application.evaluate(({ dialog }, filePath) => {
				dialog.showSaveDialog = async () => ({ canceled: false, filePath });
			}, output);
			await openArtifactExportMenu(page);
			await page.getByRole('menuitem', { name: 'Word document (.docx)', exact: true }).click();
			await expect.poll(() => readFile(output).then(data => data.subarray(0, 2).toString()).catch(() => '')).toBe('PK');
			await expect(activeTab).toHaveText(draftTitle!);
		}
		await page.screenshot({ path: testInfo.outputPath('docs-reopened-' + locale + '.png') });
	});
}

test('Docs exports DOCX, PDF and Markdown files from its title menu', { tag: ['@browser-ui'] }, async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await new QuickAccess(page).runCommand('workbench.action.document.new');
	const docs = page.locator('.ash-docs-workspace:visible');
	const body = docs.locator('.stanza-arkdown-prose').first();
	await body.click();
	await page.keyboard.insertText('Export sample 中文');
	await openArtifactExportMenu(page);
	const names = ['Word document (.docx)', 'PDF document (.pdf)', 'Markdown file (.md)'];
	for (const name of names) await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('docs-export-menu.png') });
	await page.keyboard.press('Escape');
	await page.keyboard.press('Escape');
	for (const [index, extension] of ['docx', 'pdf', 'md'].entries()) {
		await openArtifactExportMenu(page);
		const item = page.getByRole('menuitem', { name: names[index], exact: true });
		await item.focus();
		const downloading = page.waitForEvent('download');
		await item.press('Enter');
		const download = await downloading;
		expect(download.suggestedFilename()).toMatch(new RegExp(`\\.${extension}$`));
		const bytes = await readFile((await download.path())!);
		if (extension === 'docx') expect(bytes.subarray(0, 2).toString()).toBe('PK');
		else if (extension === 'pdf') expect(bytes.subarray(0, 8).toString()).toBe('%PDF-1.4');
		else expect(bytes.toString()).toContain('Export sample 中文');
		await expect(body).toHaveText('Export sample 中文');
	}
});
