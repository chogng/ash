import type { Locator } from '@playwright/test';

export function sessionsSettingsNavigation(settings: Locator): Locator {
	return settings.locator('.ash-sessions-settings-sidebar');
}

export function sessionsSettingsCloseButton(settings: Locator): Locator {
	return settings.page().locator('dialog.ash-modal-editor[open]').filter({ has: settings }).locator('.ash-modal-editor-close button');
}
