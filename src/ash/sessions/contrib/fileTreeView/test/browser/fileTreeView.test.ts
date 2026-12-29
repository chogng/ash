import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';
import { QuickAccess } from '../../../../../../../test/automation/quickaccess.js';

suite('Agent Window file tree', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	test('Agent Window file tree find opens above the tree and restores focus on Escape', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await openSessionsPage(page, 'multiHost&threadWorkspace&treeSearch');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
		const editor = page.locator('[data-part="editor"]');
		const tree = editor.getByRole('tree', { name: 'Workspace files' });
		await expect(tree).toContainText('fixture.md');
		await tree.press('Control+f');
		const find = editor.getByRole('searchbox', { name: 'Find files in Explorer' });
		await expect(find).toBeFocused();
		await expect(find.locator('..')).toHaveClass(/ash-input-box-filter/);
		await page.screenshot({ path: browserTests.info.outputPath('tree-search.png') });
		await find.fill('fixture');
		await expect(tree).not.toContainText('readme.md');
		await find.press('Escape');
		await expect(tree).toContainText('readme.md');
		await expect(find).toBeHidden();
		await expect(tree).toBeFocused();
	});
});
