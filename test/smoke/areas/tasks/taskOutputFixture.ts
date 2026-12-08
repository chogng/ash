import type { Locator } from '@playwright/test';
import type { Workbench } from '../../../automation/workbench.js';

export async function openTasksOutput(workbench: Workbench): Promise<Locator> {
	await workbench.quickaccess.runCommand('workbench.action.output.showChannels');
	await workbench.quickaccess.select('Tasks');
	const output = workbench.page.locator('[data-view-id="ash.output"]');
	await output.waitFor({ state: 'visible' });
	return output;
}
