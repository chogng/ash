import { customizeSidebar, openSidebarItem } from '../../../automation/sidebar.js';
import { sessionsSettingsNavigation } from '../../../automation/sessionsSettings.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { expect, test } from '../../../automation/test.js';

test.use({ openWorkspace: false });

test('Collab retains channel navigation while Agent settings are open', { tag: ['@electron-ui', '@browser-ui'] }, async ({ application, workbench, target }, testInfo) => {
	await workbench.quickaccess.runCommand('ash.collaboration.open');
	const channels = workbench.page.locator('.ash-collaboration');
	await expect(channels.getByRole('button', { name: 'Connect Channels', exact: true })).toBeVisible();

	let page = await workbench.openAgentsWindow(target.kind);
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await openSidebarItem(page, 'Discussions');
	await page.getByRole('button', { name: 'Contacts', exact: true }).click();
	await page.getByRole('button', { name: 'Discussion Space', exact: true }).click();
	const collaboration = page.locator('[data-part="editor"] .ash-desktop-auxiliarybar [data-view-container-id="ash.collaboration"]');
	await expect(collaboration.getByRole('button', { name: 'Connect Channels', exact: true })).toBeVisible();
	await expect(collaboration.locator('.ash-view-pane')).toHaveCount(1);
	await expect(collaboration.locator('.ash-pane-view-header')).toBeVisible();
	await expect(page.locator('[data-part="sidebar"] .ash-collab-content')).toHaveCount(0);
	await new QuickAccess(page).runCommand('workbench.action.openSettings');
	const settings = page.getByRole('region', { name: 'Settings', exact: true });
	await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Agents', exact: true }).click();
	await expect(settings.getByRole('button', { name: 'New Team', exact: true })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(settings).toHaveCount(0);
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	const dialog = await customizeSidebar(page);
	await dialog.getByRole('button', { name: 'Unpin Discussions from Sidebar', exact: true }).click();
	await expect(dialog.getByRole('button', { name: 'Pin Discussions to Sidebar', exact: true })).toBeFocused();
	await dialog.getByRole('button', { name: 'Pin Discussions to Sidebar', exact: true }).click();
	await page.keyboard.press('Escape');
	const pinnedCollab = page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Discussions', exact: true });
	await expect(pinnedCollab).toBeVisible();
	await pinnedCollab.click();
	await expect(page.locator('[data-view-container-id="ash.collaboration"]').getByRole('button', { name: 'Connect Channels', exact: true })).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('collaboration-window.png') });
	page = await workbench.reopenAgentsWindow(application, page);
	await expect(page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Discussions', exact: true })).toBeVisible();
	await expect(page.locator('[data-view-container-id="ash.collaboration"]').getByRole('button', { name: 'Connect Channels', exact: true })).toBeVisible();
});
