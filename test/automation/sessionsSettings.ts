import type { Locator } from '@playwright/test';

/** The same settings navigation moves into the editor when the sidebar is hidden. */
export function sessionsSettingsNavigation(settings: Locator): Locator {
	return settings.page().locator('.ash-sessions-settings-sidebar');
}
