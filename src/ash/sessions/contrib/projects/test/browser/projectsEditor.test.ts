import { expect } from '@playwright/test';
import { suite, test, teardown } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { Editor } from '../../../../../../../test/automation/editor.js';

suite('Projects toolbar', () => {
	const browser = useBrowserTests();
	teardown(async () => {
		expect(await browser.page.evaluate(() => window.ashSessionsIntegration.errors)).toEqual([]);
	});

	test('opens a PDF material in a modal editor and returns focus to the card', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&projectPdfPreview');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Projects', exact: true }).click();
		await page.locator('.ash-projects-view').getByRole('button', { name: 'PDF project', exact: true }).click();
		await page.getByRole('tab', { name: 'Sources', exact: true }).click();
		const context = page.locator('.ash-projects').getByRole('region', { name: 'Context', exact: true });
		const card = context.getByRole('button', { name: 'report.pdf', exact: true });
		await expect(page.locator('.ash-projects-view').getByRole('button', { name: 'report.pdf', exact: true })).toHaveCount(0);
		await card.press('Enter');
		const preview = page.getByRole('dialog', { name: 'report.pdf', exact: true });
		await expect(preview).toHaveAttribute('aria-modal', 'true');
		const controls = preview.getByRole('group', { name: 'PDF controls', exact: true });
		await expect(controls.getByRole('button', { name: 'Add note', exact: true })).toBeEnabled();
		await expect(preview.getByText('Page 1 of 1', { exact: true })).toBeVisible();
		const readingArea = preview.locator('.ash-sessions-pdf-reading-area');
		const reader = readingArea.locator('.ash-sessions-pdf-page:visible');
		const readingFocusMark = () => readingArea.evaluate(element => getComputedStyle(element, '::after').borderBlockStartWidth);
		await expect(reader).toBeFocused();
		await expect(reader).toHaveCSS('outline-style', 'none');
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await expect.poll(readingFocusMark).toBe('2px');
		}
		await preview.getByRole('button', { name: 'Close', exact: true }).press('Enter');
		await expect(preview).toBeHidden();
		await expect(card).toBeFocused();
		await card.click();
		await expect(reader).toBeFocused();
		await expect.poll(readingFocusMark).toBe('0px');
		await page.keyboard.press('Home');
		await expect(reader).toBeFocused();
		await expect.poll(readingFocusMark).toBe('2px');
	});

	test('a missing PDF material is reported by the window notification service', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&projectPdfPreview&missingProjectPdf&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const projects = page.locator('.ash-projects');
		await page.locator('.ash-projects-view').getByRole('button', { name: 'PDF project', exact: true }).click();
		await projects.getByRole('tab', { name: '来源', exact: true }).click();
		await projects.getByRole('button', { name: 'report.pdf', exact: true }).click();
		const message = '无法打开此资料。请检查源文件是否仍然可用。';
		await expect(page.locator('.ash-notification-host').getByText(message, { exact: true })).toBeVisible();
		await expect(projects.getByText(message, { exact: true })).toHaveCount(0);
	});

	test('the PDF card removes a project file with keyboard confirmation', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&projectPdfPreview&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const projects = page.locator('.ash-projects');
		await page.locator('.ash-projects-view').getByRole('button', { name: 'PDF project', exact: true }).click();
		await projects.getByRole('tab', { name: '来源', exact: true }).click();
		const context = projects.getByRole('region', { name: '上下文', exact: true });
		const card = context.getByRole('button', { name: 'report.pdf', exact: true });
		const remove = context.getByRole('button', { name: '从项目中移除 report.pdf', exact: true });
		await expect(remove).toBeVisible();
		await remove.press('Enter');
		const dialog = page.getByRole('dialog').filter({ hasText: '从此项目移除 report.pdf？' });
		await expect(dialog.getByText('同时删除 Ash 为这些项目文件保存的副本和未保存的修改。磁盘上的原文件会保留。')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
		await expect(card).toBeVisible();
		await remove.press('Enter');
		await dialog.getByRole('button', { name: '移除', exact: true }).click();
		await expect(card).toHaveCount(0);
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`sidebar creation keeps the remote project on cancel and renames the new local project on save (${locale})`, async () => {
			const { page, info } = browser;
			const chinese = locale === 'zh-CN';
			await page.goto(`/sessions.html?projectCreation&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			const projectsAction = page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item');
			await projectsAction.click();
			const projects = page.locator('.ash-projects');
			const sidebar = page.locator('[data-part="sidebar"]');
			const remote = sidebar.getByRole('button', { name: 'Remote research', exact: true });
			await remote.click();
			await expect(projects).toHaveAccessibleName('Remote research');
			const sources = projects.getByRole('tab', { name: chinese ? '来源' : 'Sources', exact: true });

			const createLabel = chinese ? '创建项目' : 'Create project';
			const create = sidebar.getByRole('button', { name: createLabel, exact: true });
			const dialog = page.getByRole('dialog');
			const name = dialog.getByRole('textbox').first();
			const appearanceLabel = chinese ? '更改项目外观' : 'Change project appearance';
			const appearance = dialog.getByRole('button', { name: appearanceLabel });
			const picker = page.getByRole('dialog', { name: appearanceLabel, exact: true });
			const blue = picker.getByRole('button', { name: chinese ? '蓝色' : 'Blue', exact: true });
			await create.click();
			await appearance.click();
			await blue.click();
			await blue.press('Escape');
			await expect(appearance).toBeFocused();
			await dialog.getByRole('button', { name: chinese ? '取消' : 'Cancel', exact: true }).click();
			await page.getByRole('button', { name: chinese ? '放弃更改' : 'Discard', exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await expect(create).toBeFocused();
			await expect(projects).toHaveAttribute('aria-label', 'Remote research');

			await create.press('Enter');
			await name.fill('Local research');
			await appearance.click();
			await expect(blue).toHaveAttribute('aria-pressed', 'false');
			const search = picker.getByRole('combobox', { name: chinese ? '搜索图标' : 'Search icons' });
			await expect(search).toBeFocused();
			await search.fill('clockface');
			await picker.getByRole('option', { name: 'clockface', exact: true }).click();
			await expect(search).toBeFocused();
			await blue.click();
			await expect(appearance.locator('[data-ash-icon-id="clockface"]')).toBeVisible();
			const previewColor = await appearance.evaluate(element => getComputedStyle(element).color);
			const done = picker.getByRole('button', { name: chinese ? '完成' : 'Done', exact: true });
			await done.click();
			await expect(appearance).toBeFocused();
			await appearance.press('Enter');
			await expect(picker.getByRole('option', { name: 'clockface', exact: true })).toHaveAttribute('aria-selected', 'true');
			await expect(blue).toHaveAttribute('aria-pressed', 'true');
			await done.click();
			await expect(appearance).toBeFocused();
			await dialog.getByRole('button', { name: chinese ? '创建' : 'Create', exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await expect(projects).toHaveAttribute('aria-label', 'Local research');
			await expect(projects.locator('.ash-projects-composer')).toBeVisible();
			await expect(projects.getByRole('tab', { name: chinese ? '概览' : 'Overview', exact: true })).toHaveAttribute('aria-selected', 'true');
			await expect(projects.getByRole('heading', { name: chinese ? '项目聊天' : 'Project chats', exact: true })).toHaveCount(0);
			for (const name of chinese ? ['指令', '记忆'] : ['Instructions', 'Memory']) {
				const heading = projects.getByRole('heading', { name, exact: true });
				await expect(heading).toBeVisible();
				await expect(heading).toHaveCSS('font-weight', '400');
			}
			await sources.click();
			const context = projects.getByRole('region', { name: chinese ? '上下文' : 'Context', exact: true });
			await expect(context.getByText(chinese
				? '添加 PDF、文档或其他文件，供此项目参考。'
				: 'Add PDFs, documents, or other files to reference in this project.', { exact: true })).toBeVisible();
			const addMaterials = context.getByRole('button', { name: chinese ? '添加项目资料' : 'Add project materials', exact: true });
			await addMaterials.press('Enter');
			const upload = page.getByRole('menuitem', { name: chinese ? '上传或添加文件' : 'Upload or add files', exact: true });
			await expect(upload).toBeFocused();
			await upload.press('ArrowDown');
			const addText = page.getByRole('menuitem', { name: chinese ? '添加文本内容' : 'Add text content', exact: true });
			await expect(addText).toBeFocused();
			await addText.press('Enter');
			const textDialog = page.getByRole('dialog', { name: chinese ? '添加文本内容' : 'Add text content', exact: true });
			const title = textDialog.getByRole('textbox', { name: chinese ? '标题' : 'Title', exact: true });
			const editor = new Editor(textDialog);
			const addContent = textDialog.getByRole('button', { name: chinese ? '添加内容' : 'Add Content', exact: true });
			await expect(title).toBeFocused();
			await expect(addContent).toBeDisabled();
			await page.screenshot({ path: info.outputPath(`project-add-text-${locale}.png`) });
			await title.fill('  Reading notes  ');
			await expect(addContent).toBeDisabled();
			const fieldHeader = textDialog.locator('.ash-project-text-field-header');
			await expect(fieldHeader.getByRole('button')).toHaveCount(0);
			const source = textDialog.locator('.ash-project-text-source');
			const placeholder = source.locator('.stanza-editor-placeholder-text');
			await expect(placeholder).toBeVisible();
			const [sourceBox, placeholderBox] = await Promise.all([source.boundingBox(), placeholder.boundingBox()]);
			expect(placeholderBox!.x - sourceBox!.x).toBeGreaterThanOrEqual(10);
			expect(placeholderBox!.y - sourceBox!.y).toBeGreaterThanOrEqual(10);
			await editor.waitForEditorFocus();
			const formatting = textDialog.locator('.ash-project-text-selection-toolbar');
			const blockStyle = formatting.getByRole('button', { name: chinese ? /^段落样式：/u : /^Block style: /u });
			await page.keyboard.press('Shift+F10');
			await expect(blockStyle).toBeFocused();
			await blockStyle.press('Enter');
			await page.getByRole('menuitemradio', { name: chinese ? '一级标题' : 'Heading 1', exact: true }).click();
			await expect(editor.input).toBeFocused();
			await page.keyboard.insertText('Reading list\n\n第一章');
			await source.locator('.view-line').last().click({ button: 'right' });
			await expect(blockStyle).toBeVisible();
			await blockStyle.press('Enter');
			await page.getByRole('menuitemradio', { name: chinese ? '编号列表' : 'Numbered list', exact: true }).press('Enter');
			await editor.waitForEditorContents(text => text === '# Reading list\n\n1. 第一章');
			for (let index = 0; index < 3; index++) await page.keyboard.press('Shift+ArrowLeft');
			await expect(formatting).toBeVisible();
			await page.keyboard.press('Alt+F10');
			const insertLink = formatting.getByRole('button', { name: chinese ? '插入链接' : 'Insert link', exact: true });
			await expect(insertLink).toBeFocused();
			const bold = formatting.getByRole('button', { name: chinese ? '粗体' : 'Bold', exact: true });
			const inactiveColor = await bold.evaluate(button => getComputedStyle(button).color);
			await bold.click();
			await editor.waitForEditorContents(text => text.endsWith('1. **第一章**'));
			await expect(bold).toHaveAttribute('aria-pressed', 'true');
			expect(await bold.evaluate(button => getComputedStyle(button).color)).not.toBe(inactiveColor);
			await formatting.getByRole('button', { name: chinese ? '斜体' : 'Italic', exact: true }).click();
			await editor.waitForEditorContents(text => text.endsWith('1. **_第一章_**'));
			await page.keyboard.press('ControlOrMeta+z');
			await editor.waitForEditorContents(text => text.endsWith('1. **第一章**'));
			await insertLink.click();
			const url = formatting.getByRole('textbox', { name: chinese ? '链接地址' : 'Link URL', exact: true });
			await expect(url).toBeFocused();
			await expect(bold).toBeHidden();
			await url.press('Escape');
			await expect(insertLink).toBeFocused();
			await insertLink.click();
			await url.fill('not-a-url');
			await url.press('Enter');
			await expect(url).toHaveAttribute('aria-invalid', 'true');
			await url.fill('https://example.com/chapter');
			await formatting.getByRole('button', { name: chinese ? '应用链接' : 'Apply link', exact: true }).click();
			await editor.waitForEditorContents(text => text.endsWith('1. **[第一章](https://example.com/chapter)**'));
			await expect(addContent).toBeEnabled();
			await addContent.press('Enter');
			await expect(textDialog).toHaveCount(0);
			await expect(addMaterials).toBeFocused();
			await expect(context.getByRole('button', { name: 'Reading notes', exact: true })).toBeVisible();
			const more = projects.getByRole('button', { name: chinese ? '更多项目操作' : 'More project actions', exact: true });
			const settings = chinese ? '项目设置' : 'Project settings';
			await more.click();
			await page.getByRole('menuitem', { name: settings, exact: true }).click();
			const settingsDialog = page.getByRole('dialog', { name: settings, exact: true });
			await expect(settingsDialog.getByRole('textbox').first()).toHaveValue('Local research');
			await settingsDialog.getByRole('textbox').first().fill('Renamed research');
			await settingsDialog.getByRole('button', { name: chinese ? '保存更改' : 'Save changes', exact: true }).click();
			await expect(settingsDialog).toHaveCount(0);
			await expect(more).toBeFocused();
			await expect(projects).toHaveAttribute('aria-label', 'Renamed research');

			await projectsAction.click();
			const card = sidebar.getByRole('button', { name: 'Renamed research', exact: true });
			await expect(card.locator('.ash-sessions-list-project-icon [data-ash-icon-id="clockface"]')).toHaveCSS('color', previewColor);
			await card.click();
			await sources.click();
			const note = context.getByRole('button', { name: 'Reading notes', exact: true });
			await expect(note).toBeVisible();
			await expect(note).toHaveAttribute('aria-haspopup', 'dialog');
			await expect(note.getByText(chinese ? '文本' : 'TEXT', { exact: true })).toBeVisible();
			await expect(note.locator('.ash-projects-material-card-excerpt')).toContainText('# Reading list');
			await note.press('Enter');
			const preview = page.getByRole('dialog', { name: 'Reading notes', exact: true });
			await expect(projects).toBeVisible();
			await expect(preview.locator('.line-numbers').first()).toHaveText('1');
			await expect(preview.getByText('第一章').first()).toBeVisible();
			await expect(preview.locator('.stanza-editor-input')).toHaveAttribute('aria-readonly', 'true');
			await page.keyboard.press('Escape');
			await expect(preview).toHaveCount(0);
			await expect(note).toBeFocused();
			const selectNote = context.getByRole('checkbox', { name: chinese ? '选择 Reading notes' : 'Select Reading notes', exact: true });
			await selectNote.press('Space');
			await expect(selectNote).toBeChecked();
			await context.getByRole('button', { name: chinese ? '移除所选（1）' : 'Remove selected (1)', exact: true }).press('Enter');
			const confirm = page.getByRole('dialog').filter({ hasText: chinese ? '从此项目移除 Reading notes？' : 'Remove Reading notes from this project?' });
			await confirm.getByRole('button', { name: chinese ? '移除' : 'Remove', exact: true }).click();
			await expect(note).toHaveCount(0);
			await expect(addMaterials).toBeFocused();
			await projectsAction.click();
			await remote.click();
			await expect(projects).toHaveAccessibleName('Remote research');
		});

		test(`returns to the project catalog and retains the draft when a project is reopened (${locale})`, async () => {
			const { page, info } = browser;
			const chinese = locale === 'zh-CN';
			await page.goto(`/sessions.html?search&catalog&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('models.hidden', [
				{ provider: 'fixture', model: 'layout-model', visible: true },
			]));
			const projectsEntry = page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item');
			const card = page.locator('.ash-projects-view [data-project-id] .ash-sessions-list-section-toggle');
			await projectsEntry.click();
			await card.click();
			const composer = page.locator('.ash-projects-composer');
			await expect(composer).toHaveAccessibleName(chinese ? '在项目中新建聊天' : 'New chat in project');
			await expect(page.locator('.ash-projects-detail-content + .ash-projects-composer')).toBeVisible();
			const form = composer.locator('.ash-chat-input-adaptive');
			await expect(form).toBeVisible();
			const editor = new Editor(composer);
			const input = editor.input;
			await input.focus();
			await editor.waitForEditorFocus();
			await expect(composer.getByRole('button', { name: chinese ? '项目或文件夹' : 'Project or folder', exact: true })).toHaveCount(0);
			const sources = page.getByRole('tab', { name: chinese ? '来源' : 'Sources', exact: true });
			const overview = page.getByRole('tab', { name: chinese ? '概览' : 'Overview', exact: true });
			await sources.click();
			const materials = page.locator('.ash-projects-materials');
			await expect(materials.getByRole('button', { name: chinese ? '使用文件夹' : 'Use a folder' })).toHaveCount(0);
			const addMaterials = materials.getByRole('button', { name: chinese ? '添加项目资料' : 'Add project materials', exact: true });
			await addMaterials.press('Enter');
			const upload = page.getByRole('menuitem', { name: chinese ? '上传或添加文件' : 'Upload or add files', exact: true });
			await expect(upload).toBeFocused();
			await upload.press('ArrowDown');
			const addText = page.getByRole('menuitem', { name: chinese ? '添加文本内容' : 'Add text content', exact: true });
			await expect(addText).toBeFocused();
			await addText.press('ArrowDown');
			const useFolder = page.getByRole('menuitem', { name: chinese ? '使用文件夹' : 'Use a folder', exact: true });
			await expect(useFolder).toBeFocused();
			await useFolder.press('Escape');
			await expect(addMaterials).toBeFocused();
			await overview.click();

			const editorHost = form.locator('.ash-chat-input-editor-host');
			const attach = form.getByRole('button', { name: chinese ? '添加上下文' : 'Add context', exact: true });
			const model = form.locator('.ash-chat-input-model-action');
			const voice = form.locator('.ash-chat-input-voice');
			await expect(form).toHaveClass(/\bexpanded\b/u);
			await expect(model).toHaveAccessibleName(chinese ? '选择模型' : 'Select model');
			const [editorBounds, attachBounds, voiceBounds, modelBounds] = await Promise.all(
				[editorHost, attach, voice, model].map(control => control.boundingBox()),
			);
			expect(attachBounds!.y).toBeGreaterThanOrEqual(editorBounds!.y + editorBounds!.height);
			expect(voiceBounds!.y).toBe(attachBounds!.y);
			expect(attachBounds!.x).toBeCloseTo(editorBounds!.x);
			expect(modelBounds!.y).toBeCloseTo(voiceBounds!.y);
			expect(modelBounds!.x).toBeGreaterThan(attachBounds!.x + attachBounds!.width);
			expect(modelBounds!.x + modelBounds!.width).toBeLessThanOrEqual(voiceBounds!.x);

			await model.press('Enter');
			const picker = page.getByRole('dialog', { name: chinese ? '选择聊天模型' : 'Choose a chat model' });
			const fixtureModel = picker.getByRole('menuitemradio', { name: 'Layout fixture' });
			await expect(fixtureModel).toBeVisible();
			await fixtureModel.press('Enter');
			const effort = picker.getByRole('slider', { name: chinese ? '推理强度' : 'Effort' });
			await expect(effort).toHaveAttribute('aria-valuetext', chinese ? '低' : 'Low');
			await effort.press('ArrowRight');
			await expect(effort).toHaveAttribute('aria-valuetext', chinese ? '高' : 'High');
			await effort.press('Escape');
			await expect(picker).toBeHidden();
			await expect(model).toBeFocused();
			await expect(model).toHaveAccessibleName(chinese ? 'Layout fixture 高' : 'Layout fixture High');

			await input.focus();
			await input.evaluate(element => {
				const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='), character => character.charCodeAt(0));
				const clipboard = new DataTransfer();
				clipboard.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
				element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }));
			});
			const thumbnail = form.getByRole('button', { name: chinese ? '预览 image.png' : 'Preview image.png', exact: true });
			await expect(thumbnail.locator('img')).toBeVisible();
			await editor.waitForEditorContents(text => text === '');
			await expect(form.getByRole('button', { name: chinese ? '发送' : 'Send', exact: true })).toBeEnabled();
			const thumbnailBounds = (await thumbnail.boundingBox())!;
			expect(thumbnailBounds.y + thumbnailBounds.height).toBeLessThanOrEqual((await editorHost.boundingBox())!.y);
			await page.screenshot({ path: info.outputPath(`project-image-composer-${locale}.png`) });
			await thumbnail.click();
			const preview = page.getByRole('dialog', { name: chinese ? '预览 image.png' : 'Preview image.png', exact: true });
			await expect(preview.getByRole('img', { name: 'image.png' })).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(thumbnail).toBeFocused();
			await input.focus();
			await editor.waitForTypeInEditor('Draft for this project');
			await input.press('Shift+Enter');
			await expect(form).toHaveClass(/\bexpanded\b/u);
			const expandedEditor = (await editorHost.boundingBox())!;
			expect((await attach.boundingBox())!.y).toBeGreaterThanOrEqual(expandedEditor.y + expandedEditor.height);
			await input.press('Backspace');
			await input.press('ArrowLeft');
			const originalEditor = await input.elementHandle();
			await page.evaluate(() => window.ashSessionsIntegration.refreshProject());
			await expect(page.locator('.ash-projects-body')).toHaveAttribute('aria-busy', 'false');
			await expect(input).toBeFocused();
			await editor.waitForTypeInEditor('!');
			await editor.waitForEditorContents(text => text === 'Draft for this projec!t');
			expect(await originalEditor!.evaluate(element => element.isConnected)).toBe(true);
			await page.locator('[data-action-id="sessions.newSession"] button').click();
			await expect(page.locator('.ash-projects')).toBeHidden();
			await projectsEntry.click();
			await expect(page.locator('.ash-projects-empty h2')).toHaveText(chinese ? '未选择项目' : 'No project selected');
			await expect(card).toBeVisible();
			await expect(composer).toBeHidden();
			await page.locator('[data-action-id="sessions.search"] button').click();
			const searchDialog = page.locator('.ash-sessions-search-dialog');
			const search = searchDialog.getByRole('combobox');
			await search.fill('Search project fixture');
			await searchDialog.getByRole('option', { name: /Search project fixture/ }).click();
			await expect(page.locator('.ash-projects')).toHaveAccessibleName('Search project fixture');
			await editor.waitForEditorContents(text => text === 'Draft for this projec!t');
			expect(await originalEditor!.evaluate(element => element.isConnected)).toBe(true);
			await projectsEntry.click();
			await card.click();
			await editor.waitForEditorContents(text => text === 'Draft for this projec!t');
			expect(await originalEditor!.evaluate(element => element.isConnected)).toBe(true);
			await expect(thumbnail).toBeVisible();
			for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
				await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
				for (const width of [1280, 600]) {
					await page.setViewportSize({ width, height: 720 });
					const projectPane = page.locator('.ash-projects');
					await expect.poll(async () => {
						const bounds = await composer.boundingBox();
						return bounds ? bounds.x + bounds.width : Number.POSITIVE_INFINITY;
					}).toBeLessThanOrEqual(width);
					const bounds = (await composer.boundingBox())!;
					expect(bounds.width).toBeGreaterThan(200);
					expect(bounds.height).toBeGreaterThan(30);
					expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
					const detail = (await page.locator('.ash-projects-detail').boundingBox())!;
					const content = (await page.getByRole('tabpanel').locator('.ash-projects-detail-content').boundingBox())!;
					expect(bounds.y).toBeGreaterThanOrEqual(content.y + content.height);
					expect(bounds.y + bounds.height).toBeCloseTo(detail.y + detail.height);
					expect(bounds.x + bounds.width / 2).toBeCloseTo(detail.x + detail.width / 2);
					expect(bounds.width).toBeCloseTo(Math.min(detail.width, 902));
					await expect(composer).toBeInViewport({ ratio: 1 });
					const card = projectPane.locator('.ash-projects-detail-card');
					const instructions = card.getByRole('region', { name: chinese ? '指令' : 'Instructions', exact: true });
					const files = card.getByRole('region', { name: chinese ? '上下文' : 'Context', exact: true });
					await expect(instructions).toBeVisible();
					await expect(files).toHaveCount(0);
					const instructionBounds = (await instructions.boundingBox())!;
					await sources.click();
					await expect(composer).toBeHidden();
					await expect(files).toBeVisible();
					expect((await files.boundingBox())!.width).toBeCloseTo(instructionBounds.width);
					await overview.click();
					await expect(composer.locator('.ash-chat-input-part')).toHaveCSS('padding', '0px');
					await page.screenshot({ path: info.outputPath(`project-composer-${locale}-${theme}-${width}.png`) });
				}
			}
			await thumbnail.focus();
			await page.keyboard.press('Tab');
			const remove = form.getByRole('button', { name: chinese ? '移除 image.png' : 'Remove image.png', exact: true });
			await expect(remove).toBeFocused();
			await remove.press('Enter');
			await expect(thumbnail).toHaveCount(0);
			await expect(input).toBeFocused();
			await editor.waitForEditorContents(text => text === 'Draft for this projec!t');
		});

		test(`keeps project dialog sizing and content insets independent of stylesheet order (${locale})`, async () => {
			const { page, info } = browser;
			await page.goto(`/sessions.html?search&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			const create = page.getByRole('toolbar', { name: locale === 'zh-CN' ? '项目操作' : 'Project actions', exact: true })
				.getByRole('button', { name: locale === 'zh-CN' ? '创建项目' : 'Create project', exact: true });
			await create.press('Enter');
			const dialog = page.getByRole('dialog');
			const close = dialog.getByRole('button', { name: locale === 'zh-CN' ? '关闭对话框' : 'Close Dialog', exact: true });
			// Loading the base widget last must not replace the host's geometry.
			const lateBaseStyles = await page.addStyleTag({ path: 'src/ash/base/browser/ui/dialog/dialog.css' });
			for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
				await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
				for (const { width, height } of [{ width: 1280, height: 720 }, { width: 500, height: 360 }]) {
					await page.setViewportSize({ width, height });
					await expect(dialog).toHaveCSS('width', `${Math.min(520, width - 40)}px`);
					if (height < 400) await expect(dialog).toHaveCSS('height', `${height - 40}px`);
					await expect(dialog).toHaveCSS('padding', '12px');
					await expect(dialog).toHaveCSS('border-radius', '12px');
					await expect(dialog.locator('.ash-dialog-header')).toHaveCSS('gap', '8px');
					await expect(dialog.locator('.ash-dialog-header')).toHaveCSS('height', '28px');
					await expect(close).toHaveCSS('width', '28px');
					await expect(close).toHaveCSS('height', '28px');
					await expect(close).toHaveCSS('border-radius', '8px');
					await expect(close.locator('[data-ash-icon-id="dialog-close"]')).toHaveCSS('width', '20px');
					const alignment = await close.evaluate(button => {
						const header = button.closest('header')!.getBoundingClientRect();
						const target = button.getBoundingClientRect();
						return target.top + target.height / 2 - header.top - header.height / 2;
					});
					expect(alignment).toBeCloseTo(0);
					await expect(dialog.locator('.ash-dialog-body')).toHaveCSS('padding', '0px');
					const bounds = (await dialog.boundingBox())!;
					expect(bounds.x).toBeGreaterThanOrEqual(20);
					expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 20);
					expect(bounds.y).toBeGreaterThanOrEqual(20);
					expect(bounds.y + bounds.height).toBeLessThanOrEqual(height - 20);
					if (height >= 400) {
						expect(await dialog.evaluate(element => element.scrollHeight <= element.clientHeight)).toBe(true);
					}
					if (theme === 'ash-light') await page.screenshot({ path: info.outputPath(`project-dialog-${locale}-${width}.png`) });
				}
			}
			await lateBaseStyles.evaluate(element => element.parentNode?.removeChild(element));
			await expect(create).toBeHidden();
			await page.keyboard.press('Escape');
			await expect(dialog).toHaveCount(0);
			await expect(page.locator('.ash-projects')).toBeFocused();
		});

		test(`navigates project pages and opens project actions from the keyboard (${locale})`, async () => {
			const { page } = browser;
			const chinese = locale === 'zh-CN';
			await page.goto(`/sessions.html?search&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			const projectRow = page.locator('.ash-projects-view .ash-sessions-list-project-row');
			const row = projectRow.locator('.ash-sessions-list-section-toggle');
			const project = page.locator('.ash-projects');
			await expect(project).toBeFocused();
			await expect(row).toBeVisible();
			const rowActions = projectRow.locator('.ash-sessions-list-actions');
			await expect(rowActions).toHaveCSS('opacity', '0');
			await row.focus();
			await expect(rowActions).toHaveCSS('opacity', '1');
			await page.keyboard.press('Enter');
			const overview = project.getByRole('tab', { name: chinese ? '概览' : 'Overview', exact: true });
			const sources = project.getByRole('tab', { name: chinese ? '来源' : 'Sources', exact: true });
			await expect(overview).toHaveAttribute('aria-selected', 'true');
			await overview.press('ArrowRight');
			await expect(sources).toBeFocused();
			await expect(overview).toHaveAttribute('aria-selected', 'true');
			await sources.press('Enter');
			await expect(sources).toHaveAttribute('aria-selected', 'true');
			await expect(project.getByRole('tabpanel')).toHaveAccessibleName(chinese ? '来源' : 'Sources');
			await expect(page.locator('.ash-sessions-titlebar').getByRole('navigation', { name: chinese ? '项目导航' : 'Project navigation' })).toHaveCount(0);

			const pin = project.getByRole('button', { name: chinese ? '置顶项目' : 'Pin project', exact: true });
			await pin.press('Enter');
			const unpin = project.getByRole('button', { name: chinese ? '取消置顶项目' : 'Unpin project', exact: true });
			await expect(unpin).toHaveAttribute('aria-pressed', 'true');
			await row.press('Shift+F10');
			await expect(page.getByRole('menuitem', { name: chinese ? '取消置顶' : 'Unpin', exact: true })).toBeVisible();
			await page.keyboard.press('Escape');
			await unpin.press('Enter');
			await expect(pin).toHaveAttribute('aria-pressed', 'false');

			const more = project.getByRole('button', { name: chinese ? '更多项目操作' : 'More project actions', exact: true });
			await more.press('Enter');
			const settings = page.getByRole('menuitem', { name: chinese ? '项目设置' : 'Project settings', exact: true });
			const menu = page.getByRole('menu').filter({ has: settings });
			await expect(settings).toBeFocused();
			const trailingGap = await menu.evaluate(element => {
				const labelRightEdges = [...element.querySelectorAll('.ash-button-label')].map(label => {
					const text = label.ownerDocument.createRange();
					text.selectNodeContents(label);
					return text.getBoundingClientRect().right;
				});
				return element.getBoundingClientRect().right - Math.max(...labelRightEdges);
			});
			expect(trailingGap).toBeGreaterThanOrEqual(0);
			expect(trailingGap).toBeLessThanOrEqual(24);
			await settings.press('ArrowDown');
			const memoryLabel = chinese ? '项目记忆' : 'Project memory';
			await page.getByRole('menuitem', { name: memoryLabel, exact: true }).press('Enter');
			const memories = page.getByRole('dialog', { name: memoryLabel, exact: true });
			await expect(memories).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(memories).toHaveCount(0);
			await expect(more).toBeFocused();
			await more.press('Alt+F1');
			await expect(page.locator('.ash-accessible-view-content')).toHaveValue(chinese ? /在「概览」和「来源」之间移动/ : /move between Overview and Sources/);
			await page.keyboard.press('Escape');
			await expect(more).toBeFocused();
		});

		test(`shows project metadata only in the localized hover preview (${locale})`, async () => {
			const { page, info } = browser;
			const chinese = locale === 'zh-CN';
			const updatedAt = new Date('2026-10-25T18:00:00Z');
			const createdAt = updatedAt.getTime() - 5 * 86_400_000;
			await page.clock.setFixedTime(new Date('2026-10-28T18:00:00Z'));
			await page.goto(
				`/sessions.html?search&locale=${locale}&projectUpdatedAt=${updatedAt.getTime()}&projectCreatedAt=${createdAt}`,
			);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			const card = page.locator('.ash-projects-view [data-project-id] .ash-sessions-list-section-toggle');
			await expect(card).toHaveAccessibleName('Search project fixture');
			await expect(card).toHaveText('Search project fixture');
			await expect(card.locator('time')).toHaveCount(0);
			const preview = page.getByRole('tooltip').locator('.ash-sessions-list-preview');
			const time = preview.locator('.ash-sessions-list-preview-heading time');
			await card.hover();
			await expect(time).toHaveText(chinese ? '3天前' : '3 days ago');
			await expect(time).toHaveAttribute('datetime', updatedAt.toISOString());
			await expect(preview.getByText('Synthetic project for Search navigation', { exact: true })).toBeVisible();
			await expect(preview.locator('.ash-sessions-list-preview-count')).toHaveText(chinese ? '0 个聊天' : '0 chats');
			await page.screenshot({ path: info.outputPath(`projects-hover-preview-${locale}.png`) });
			await page.mouse.move(700, 100);
			await expect(preview).toHaveCount(0);
			await page.clock.setFixedTime(new Date('2026-10-29T18:00:00Z'));
			await page.getByRole('toolbar', { name: chinese ? '项目操作' : 'Project actions', exact: true }).getByRole('button', { name: chinese ? '筛选项目' : 'Filter projects', exact: true }).focus();
			await card.focus();
			await expect(time).toHaveText(chinese ? '4天前' : '4 days ago');
			await expect(card).toHaveAccessibleDescription(/Search project fixture/);
			await page.keyboard.press('Escape');
			await expect(preview).toHaveCount(0);
			await expect(card).toBeFocused();
		});

		test(`opens shared project actions by keyboard and preserves pinning (${locale})`, async () => {
			const { page } = browser;
			const chinese = locale === 'zh-CN';
			await page.goto(`/sessions.html?search&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			const row = page.locator('.ash-projects-view [data-project-id]');
			const card = row.getByRole('button', { name: 'Search project fixture', exact: true });
			const heading = page.locator('.ash-projects-empty h2');
			const toolbar = row.getByRole('toolbar');
			const more = toolbar.getByRole('button', { name: chinese ? '更多项目操作' : 'More project actions', exact: true });
			const menu = page.getByRole('menu');
			const pin = menu.getByRole('menuitem', { name: chinese ? '置顶' : 'Pin', exact: true });
			const unpin = menu.getByRole('menuitem', { name: chinese ? '取消置顶' : 'Unpin', exact: true });
			await heading.click();
			await expect(toolbar).toHaveCSS('opacity', '0');
			await expect(toolbar).toHaveCSS('pointer-events', 'none');
			await card.hover();
			await expect(toolbar).toHaveCSS('opacity', '1');
			await expect(toolbar).toHaveCSS('pointer-events', 'auto');
			await page.mouse.move(0, 0);
			await expect(toolbar).toHaveCSS('opacity', '0');
			await card.press('Shift+F10');
			await expect(pin).toBeFocused();
			await expect(menu).toHaveCSS('min-width', '0px');
			await expect(more).toHaveAttribute('aria-expanded', 'false');
			await page.keyboard.press('Escape');
			await expect(card).toBeFocused();
			await card.press('Alt+F1');
			await expect(page.locator('.ash-accessible-view-content')).toHaveValue(
				chinese ? /查看「项目记忆」/ : /view Project memory/,
			);
			await page.keyboard.press('Escape');
			await expect(card).toBeFocused();
			await page.keyboard.press('Tab');
			await expect(more).toBeFocused();
			await page.keyboard.press('Enter');
			await expect(more).toHaveAttribute('aria-expanded', 'true');
			await expect(menu).toHaveCSS('min-width', '0px');
			await pin.press('Enter');
			await expect(menu).toHaveCount(0);
			await expect(more).toBeFocused();
			await more.press('Enter');
			await expect(unpin).toBeFocused();
			await unpin.press('Enter');
			await more.press('Enter');
			await expect(pin).toBeVisible();
			const settings = menu.getByRole('menuitem', { name: chinese ? '项目设置' : 'Project settings', exact: true });
			const memoryLabel = chinese ? '项目记忆' : 'Project memory';
			const memory = menu.getByRole('menuitem', { name: memoryLabel, exact: true });
			await settings.press('ArrowDown');
			await expect(memory).toBeFocused();
			await memory.press('Enter');
			const dialog = page.getByRole('dialog', { name: memoryLabel, exact: true });
			await expect(dialog).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(dialog).toHaveCount(0);
			await expect(more).toBeFocused();
		});

		test(`uses the shared toolbar for sorting and creating projects and finds projects through Global Search (${locale})`, async () => {
			const { page } = browser;
			const chinese = locale === 'zh-CN';
			await page.goto(`/sessions.html?search&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			const sidebar = page.locator('[data-part="sidebar"]');
			const toolbar = sidebar.locator('.ash-pane-composite-title').getByRole('toolbar', { name: chinese ? '项目操作' : 'Project actions', exact: true });
			const filter = toolbar.getByRole('button', { name: chinese ? '筛选项目' : 'Filter projects', exact: true });
			const create = toolbar.getByRole('button', { name: chinese ? '创建项目' : 'Create project', exact: true });
			const globalSearch = page.locator('.ash-sessions-titlebar').getByRole('button', { name: chinese ? '全局搜索' : 'Global Search', exact: true });
			const row = sidebar.getByRole('button', { name: 'Search project fixture', exact: true });
			const sort = page.getByRole('menuitem', { name: chinese ? /^排序方式 / : /^Sort By / });
			const menu = page.locator('.ash-sessions-list-menu');
			const emptyState = page.locator('.ash-projects-empty');
			const dialog = page.getByRole('dialog', { name: chinese ? '创建项目' : 'Create a project', exact: true });

			await expect(emptyState.getByRole('heading', { name: chinese ? '未选择项目' : 'No project selected' })).toBeVisible();
			await emptyState.getByRole('button', { name: chinese ? '新建项目' : 'New project', exact: true }).press('Enter');
			await expect(dialog).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(dialog).toHaveCount(0);

			await expect(toolbar.getByRole('button')).toHaveCount(3);
			await expect(toolbar.getByRole('button', { name: chinese ? /^(收起|展开)所有项目$/ : /^(Collapse|Expand) All Projects$/ })).toBeVisible();
			await expect(toolbar.locator('[data-ash-icon-id="search"]')).toHaveCount(0);
			await expect(globalSearch).toBeVisible();
			const filterIcon = filter.locator('[data-ash-icon-id="list-filter"]');
			await expect(filterIcon).toBeVisible();
			await expect(filterIcon).toHaveCSS('font-size', '20px');
			await expect(create.locator('[data-ash-icon-id="add"]')).toBeVisible();
			await expect(toolbar.locator('button[tabindex="0"]')).toHaveCount(1);
			await filter.press('ArrowDown');
			await expect(sort).toBeFocused();
			await sort.press('ArrowRight');
			await expect(menu.getByRole('menuitemradio')).toHaveCount(3);
			const sortName = chinese ? '按名称' : 'Alphabetical';
			await menu.getByRole('menuitemradio', { name: sortName, exact: true }).press('Enter');
			await expect(filter).toBeFocused();
			await filter.press('Enter');
			await expect(sort).toHaveAccessibleName(chinese ? '排序方式 按名称' : 'Sort By Alphabetical');
			await page.keyboard.press('Escape');
			await filter.press('ControlOrMeta+f');
			await expect(sidebar.getByRole('searchbox')).toHaveCount(0);
			const searchDialog = page.locator('.ash-sessions-search-dialog');
			const query = searchDialog.getByRole('combobox');
			await expect(query).toBeFocused();
			await query.fill('Search project fixture');
			await expect(searchDialog.getByRole('option', { name: /Search project fixture/ })).toBeVisible();
			await query.press('Escape');
			await expect(filter).toBeFocused();
			await expect(row).toBeVisible();

			await filter.focus();
			await page.keyboard.press('ArrowRight');
			await expect(create).toBeFocused();
			await page.keyboard.press('Enter');
			const title = dialog.getByRole('textbox', { name: chinese ? '你正在做什么？' : 'What are you working on?', exact: true });
			await expect(title).toBeFocused();
			await title.fill('Unavailable project save');
			const submit = dialog.getByRole('button', { name: chinese ? '创建' : 'Create', exact: true });
			await submit.click();
			await expect(dialog.getByRole('alert')).toContainText("Web App Server operation 'project/create' is unavailable");
			await expect(submit).toBeEnabled();
			await page.keyboard.press('Escape');
			await page.getByRole('button', { name: chinese ? '放弃更改' : 'Discard', exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await expect(create).toBeFocused();
			await filter.press('Alt+F1');
			await expect(page.locator('.ash-accessible-view-content')).toHaveValue(
				chinese ? /使用顶部导航中的「搜索」或标题栏中的「全局搜索」按名称查找项目/ : /Find projects by name using Search in the top navigation or Global Search in the title bar/,
			);
			await page.keyboard.press('Escape');
			await expect(filter).toBeFocused();

			const command = chinese ? '切换已归档项目视图' : 'Toggle Archived Projects';
			const palette = page.locator('.ash-quick-pick');
			for (const archived of [true, false]) {
				await page.keyboard.press('F1');
				await palette.getByRole('combobox').fill(`>${command}`);
				await palette.getByText(command, { exact: true }).click();
				if (archived) await expect(sidebar.getByRole('heading', { name: chinese ? '已归档' : 'Archived', exact: true })).toBeFocused();
				else await expect(row).toBeFocused();
			}
		});
	}
});

suite('Projects loading states', () => {
	const browser = useBrowserTests();
	teardown(async () => {
		expect(await browser.page.evaluate(() => window.ashSessionsIntegration.errors)).toEqual([]);
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`uses layout-matched skeletons and retains loaded content during refresh (${locale})`, async () => {
			const { page, info } = browser;
			const chinese = locale === 'zh-CN';
			await page.goto(`/sessions.html?search&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			const holdList = () =>
				page.evaluateHandle(() => {
					const projects = globalThis.ashWebWorkbenchHost!.api.projects;
					const original = projects.list;
					let finish!: () => void;
					const pending = new Promise<void>(resolve => {
						finish = resolve;
					});
					projects.list = async () => {
						await pending;
						return original.call(projects);
					};
					return {
						release: () => {
							projects.list = original;
							finish();
						},
					};
				});
			const projects = page.locator('.ash-projects');
			const sidebar = page.locator('.ash-projects-view');
			const body = sidebar.locator('.ash-projects-view-list');
			const listSkeleton = sidebar.locator('.ash-projects-skeleton');
			const skeleton = projects.locator('.ash-projects-skeleton');
			const firstLoad = await holdList();
			try {
				await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
				await expect(body).toHaveAttribute('aria-busy', 'true');
				await expect(listSkeleton).toHaveAttribute('aria-hidden', 'true');
				await expect(listSkeleton.locator('.ash-projects-skeleton-card')).toHaveCount(6);
				await expect(listSkeleton.locator('button, input, [tabindex]')).toHaveCount(0);
				await expect(sidebar.getByRole('status')).toHaveText(chinese ? '正在加载项目…' : 'Loading projects…');
				await expect(projects.locator('.ash-projects-empty')).toBeVisible();
				for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
					await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
					const block = listSkeleton.locator('.ash-projects-skeleton-name').first();
					await expect(block).toBeVisible();
					const colors = await block.evaluate(element => ({
						fill: getComputedStyle(element).backgroundColor,
						canvas: getComputedStyle(element.closest('[data-part="sidebar"]')!).backgroundColor,
						outline: getComputedStyle(element).outlineStyle,
					}));
					if (theme.includes('contrast')) {
						expect(colors.outline).toBe('solid');
					} else {
						expect(colors.fill).not.toBe(colors.canvas);
					}
					await page.screenshot({ path: info.outputPath(`projects-list-loading-${locale}-${theme}.png`) });
				}
				const before = (await listSkeleton.locator('.ash-projects-skeleton-card').first().boundingBox())!;
				await firstLoad.evaluate(gate => gate.release());
				await expect(body).toHaveAttribute('aria-busy', 'false');
				await expect(listSkeleton).toHaveCount(0);
				const after = (await sidebar.locator('[data-project-id] .ash-sessions-list-section-toggle').boundingBox())!;
				expect({ x: after.x, y: after.y, width: after.width, height: after.height }).toEqual(before);
			} finally {
				await firstLoad.evaluate(gate => gate.release());
				await firstLoad.dispose();
			}

			const detailLoad = await holdList();
			try {
				await sidebar.getByRole('button', { name: 'Search project fixture', exact: true }).click();
				await expect(skeleton).toHaveClass(/ash-projects-detail/);
				await expect(projects.getByRole('heading', { level: 1 })).toHaveCount(0);
				await expect(projects.getByRole('status')).toHaveText(chinese ? '正在加载项目…' : 'Loading projects…');
				await expect(projects.getByRole('tablist')).toHaveCount(0);
				for (const width of [1280, 720]) {
					await page.setViewportSize({ width, height: 720 });
					await page.emulateMedia({ reducedMotion: 'reduce' });
					await expect.poll(() => skeleton.evaluate(element => {
						const content = element.querySelector('.ash-projects-detail-content')!;
						return content.getBoundingClientRect().width - element.getBoundingClientRect().width;
					})).toBeCloseTo(0);
					expect(await skeleton.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
					expect(await skeleton.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0);
					await page.screenshot({ path: info.outputPath(`projects-detail-loading-${locale}-${width}.png`) });
				}
				await detailLoad.evaluate(gate => gate.release());
				await expect(projects).toHaveAccessibleName('Search project fixture');
				await expect(skeleton).toHaveCount(0);
				await expect(projects.getByRole('tablist')).toBeVisible();
			} finally {
				await detailLoad.evaluate(gate => gate.release());
				await detailLoad.dispose();
			}

			const refresh = await holdList();
			try {
				await page.evaluate(() => window.ashSessionsIntegration.refreshProject());
				await expect(body).toHaveAttribute('aria-busy', 'true');
				await expect(projects).toHaveAccessibleName('Search project fixture');
				await expect(projects.locator('.ash-projects-description')).toHaveText(
					'Synthetic project for Search navigation',
				);
				await expect(skeleton).toHaveCount(0);
				await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
				await expect(body).toHaveAttribute('aria-busy', 'true');
				await expect(sidebar.locator('[data-project-id] .ash-sessions-list-section-toggle .ash-sessions-list-section-label')).toHaveText('Search project fixture');
				await expect(skeleton).toHaveCount(0);
				await refresh.evaluate(gate => gate.release());
				await expect(body).toHaveAttribute('aria-busy', 'false');
			} finally {
				await refresh.evaluate(gate => gate.release());
				await refresh.dispose();
			}
		});
	}
});
