import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { QuickAccess } from '../../../../../../../test/automation/quickaccess.js';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';
import { agentWindowCommentsSetting } from '../../common/comments.js';

suite('Agent Window comments', () => {
	const browser = useBrowserTests();
	checkSessionsErrors(browser);

	test('registers Comments independently of the opt-in editor UI', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1440, height: 900 });
		await openSessionsPage(page, 'multiHost&threadWorkspace&treeSearch');
		const enabled = () => page.evaluate(key => window.ashSessionsIntegration.getConfiguration(key), agentWindowCommentsSetting);
		expect(await enabled()).toBe(false);
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await new QuickAccess(page).runCommand('workbench.action.showComments');
		await expect(page.locator('.ash-comments-list')).toHaveText('No comments.');
		await expect(page.locator('.ash-comments-list')).toBeVisible();
		expect(await enabled()).toBe(false);
		await page.evaluate(key => window.ashSessionsIntegration.updateConfiguration(key, true), agentWindowCommentsSetting);
		expect(await enabled()).toBe(true);
	});
});
