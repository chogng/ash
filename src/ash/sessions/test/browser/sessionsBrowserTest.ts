import { expect, type Page } from '@playwright/test';
import { setup, teardown } from 'mocha';
import type { } from '../../../../../test/fixtures/browser/sessions.page.js';

export async function openSessionsPage(page: Page, query: string): Promise<void> {
	await page.goto(`/sessions.html?${query}`);
	await page.locator('body[data-ready="true"]').waitFor();
}

/** Capture errors across navigations. The browser context also checks uncaught exceptions. */
export function checkSessionsErrors(browser: { readonly page: Page; }): void {
	let consoleErrors: string[];
	setup(() => {
		consoleErrors = [];
		browser.page.on('console', message => {
			if (message.type() === 'error') consoleErrors.push(message.text());
		});
	});

	teardown(async () => {
		const status = () => browser.page.evaluate(() => {
			const integration = window.ashSessionsIntegration;
			return integration && { errors: integration.errors, details: integration.errorDetails };
		});
		if (await status()) await expect.poll(status).toEqual({ errors: [], details: [] });
		expect(consoleErrors).toEqual([]);
	});
}
