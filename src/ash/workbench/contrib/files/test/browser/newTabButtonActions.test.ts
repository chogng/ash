import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import '../../../../../editor/test/browser/testEditorDom.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { EditorPanes } from '../../../../browser/editor.js';
import { IEditorPart } from '../../../../browser/parts/editor/editorPart.js';
import { IEditorGroupsService, type IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IUntitledTextEditorService } from '../../../../services/untitled/common/untitledTextEditorService.js';
import { createTestEditorServices } from '../../../../test/common/testEditorServices.js';
import { emptyEditorServiceState } from '../../../../test/common/testEditorService.js';
import '../../../markdown/browser/markdown.contribution.js';
import { MARKDOWN_EDITOR_ID } from '../../../markdown/common/arkdownEditor.js';
import '../../browser/fileActions.contribution.js';
import type { } from '../../../../test/browser/parts/fixtures/composite.page.js';

test('a new Markdown tab prefers the registered Markdown editor and releases a failed draft', async () => {
	using services = createTestEditorServices();
	const group = { id: 5, inputs: [] } as unknown as IEditorGroup;
	services.registerInstance(IEditorGroupsService, { activeGroup: group, activateGroup: () => group } as unknown as IEditorGroupsService);
	services.registerInstance(IEditorPart, {
		getEditorPaneChoices: input => EditorPanes.getEditorPanesForInput(input!),
	} as IEditorPart);
	const drafts = services.get(IUntitledTextEditorService);
	let draft: ReturnType<typeof drafts.get>;
	services.registerInstance(IEditorService, {
		...emptyEditorServiceState,
		openEditor: async (input, options, target) => {
			draft = drafts.get(input.resource);
			assert.equal(input.languageId, 'markdown');
			assert.equal(options?.preferredEditorId, MARKDOWN_EDITOR_ID);
			assert.deepEqual(target, { groupId: 5 });
			throw new Error('Markdown editor unavailable');
		},
	});
	const command = CommandsRegistry.getCommand('workbench.action.files.newMarkdownDocumentFromNewTabButton')!;
	await assert.rejects(async () => services.invokeFunction(command), /Markdown editor unavailable/u);
	assert.ok(draft);
	assert.equal(drafts.get(draft.resource), undefined);
});

suite('Editor tab bar new tab button', () => {
	const browserTests = useBrowserTests();

	test('the setting follows multiple tabs live and Enter creates a pinned text tab', async () => {
		const { page } = browserTests;
		await page.goto('/composite.html?editorTabs&editorMenu&locale=zh-CN');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		await page.evaluate(() => window.ashEditorTitleIntegration.open('first', true));
		const title = page.locator('#editor-tabs-host .ash-editor-title-control');
		const add = title.getByRole('button', { name: '添加标签页', exact: true });
		const set = (key: string, value: string | boolean) => page.evaluate(
			({ key, value }) => window.ashCompositeIntegration.setEditorConfiguration(key, value), { key, value });
		await expect(add).toHaveCount(0);
		await set('workbench.editor.newTabButton', true);
		await expect(add).toBeVisible();
		const tab = await title.locator('.ash-tab').first().boundingBox();
		const button = await add.boundingBox();
		assert.ok(tab && button);
		expect(button.x).toBeGreaterThanOrEqual(tab.x + tab.width - 1);
		expect(button.x - tab.x - tab.width).toBeLessThan(tab.height);
		for (const mode of ['single', 'none']) {
			await set('workbench.editor.showTabs', mode);
			await expect(add).toHaveCount(0);
		}
		await set('workbench.editor.showTabs', 'multiple');
		await add.press('Enter');
		const menu = page.getByRole('menu');
		await expect(menu.locator('.ash-button-label')).toHaveText(['新建无标题文本文件', '新建 Markdown 文档']);
		await page.keyboard.press('Escape');
		await expect(add).toBeFocused();
		await add.click();
		await page.keyboard.press('Enter');
		await expect(title.getByRole('tab', { name: 'Untitled-1', exact: true })).toHaveAttribute('aria-selected', 'true');
		const group = await page.evaluate(() => window.ashEditorTitleIntegration.state().groups[0]!);
		expect(group.tabs).toEqual(['first.ts', 'Untitled-1']);
		expect(group.previews).toEqual([true, false]);
		await set('workbench.editor.newTabButton', false);
		await expect(add).toHaveCount(0);
	});

	test('Markdown opens at the end of the clicked group and becomes the default across groups', async () => {
		const { page } = browserTests;
		await page.goto('/composite.html?editorTabs&editorMenu');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		await page.evaluate(async () => {
			await window.ashCompositeIntegration.setEditorConfiguration('workbench.editor.newTabButton', true);
			const editor = window.ashEditorTitleIntegration;
			await editor.open('first');
			await editor.open('second');
			await editor.open('first');
			await editor.split();
		});
		const groups = page.locator('#editor-tabs-host .ash-editor-group');
		const buttons = groups.getByRole('button', { name: 'Add Tab', exact: true });
		await expect(buttons).toHaveCount(2);
		const state = () => page.evaluate(() => window.ashEditorTitleIntegration.state());
		const before = await state();
		expect(before.active).toBe(before.groups[1]!.id);
		await buttons.first().click();
		const menu = page.getByRole('menu');
		await menu.getByRole('menuitem', { name: 'New Markdown Document' }).click();
		await expect(groups.first().getByRole('tab', { name: 'Untitled-1', exact: true })).toBeVisible();
		const after = await state();
		expect(after.active).toBe(before.groups[0]!.id);
		expect(after.groups[0]!.tabs).toEqual(['first.ts', 'second.ts', 'Untitled-1']);
		expect(after.groups[1]!.tabs).toEqual(before.groups[1]!.tabs);
		expect(await page.evaluate(() => window.ashEditorTitleIntegration.activeLanguage())).toBe('markdown');
		await buttons.last().click();
		await expect(menu.locator('.ash-button-label')).toHaveText(['New Markdown Document', 'New Untitled Text File']);
		await expect(menu.locator('.ash-menu-hint')).toHaveText('Recently Used');
		await buttons.last().click();
		await expect(menu).toHaveCount(0);
		await expect(groups.last().getByRole('tab', { name: 'Untitled-2', exact: true })).toBeVisible();
		expect(await page.evaluate(() => window.ashEditorTitleIntegration.activeLanguage())).toBe('markdown');
	});
});
