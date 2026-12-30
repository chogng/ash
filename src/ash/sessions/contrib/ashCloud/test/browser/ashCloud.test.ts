import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { sessionsSettingsNavigation } from '../../../../../../../test/automation/sessionsSettings.js';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';

suite('Ash Cloud settings', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	test('selects one server, authenticates management only, publishes a site and uploads a private file', async () => {
		const { page, context } = browserTests;
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		const origin = 'https://ash-cloud.example.test:8876';
		const key = 'e'.repeat(64);
		const writes: string[] = [];
		await page.route(origin + '/**', async route => {
			const request = route.request();
			const url = new URL(request.url());
			if (url.pathname === '/health') {
				expect(request.headers().authorization).toBeUndefined();
				return route.fulfill({
					status: 204, headers: {
						'X-Ash-Share-Protocol': '1', 'X-Ash-Cloud-Protocol': '1',
						'Access-Control-Expose-Headers': 'X-Ash-Share-Protocol, X-Ash-Cloud-Protocol',
					}
				});
			}
			expect(request.headers().authorization).toBe('Bearer ' + key);
			if (url.pathname === '/v1/info') return route.fulfill({ json: { protocol: 1, capabilities: ['share', 'sites', 'files'] } });
			if (request.method() === 'GET') return route.fulfill({ json: [] });
			writes.push(request.method() + ' ' + url.pathname);
			expect(request.headers()['content-type']).toContain('multipart/form-data');
			if (request.method() === 'PUT') {
				expect(request.headers()['if-match']).toBe('0');
				expect(request.postData()).toContain('name="index.html"');
				return route.fulfill({ status: 201, json: { url: 'https://ash-cloud.example.test:18080/' } });
			}
			expect(request.postData()).toContain('filename="private.txt"');
			return route.fulfill({ status: 201, json: { id: 'id' } });
		});
		await openSessionsPage(page, 'locale=en');
		await page.getByRole('button', { name: 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
		const settings = page.getByRole('region', { name: 'Settings', exact: true });
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Ash Cloud', exact: true }).click();
		await page.getByRole('button', { name: 'Enter address', exact: true }).click();
		const address = page.getByRole('textbox', { name: 'Ash Cloud server' });
		await address.fill(origin);
		await address.press('Enter');
		await page.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true }).click();
		await expect(settings).toContainText('Share is ready');
		const password = page.locator('input[type=password]:visible');
		await password.fill(key);
		await password.press('Enter');
		await expect(settings).toContainText('Share, Sites and Files are ready');
		await expect(settings).not.toContainText(key);

		await page.getByRole('button', { name: 'Ash Cloud: Manage Sites' }).click();
		await page.getByText('Publish a new site…', { exact: true }).click();
		await page.getByRole('textbox', { name: 'Site name' }).fill('demo');
		await page.keyboard.press('Enter');
		const html = page.waitForEvent('filechooser');
		await page.getByText('One HTML file', { exact: true }).click();
		await (await html).setFiles({ name: 'app.html', mimeType: 'text/html', buffer: Buffer.from('<h1>Hello</h1>') });
		await page.getByRole('dialog').getByRole('button', { name: 'Publish', exact: true }).click();
		await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('https://ash-cloud.example.test:18080/');

		await page.getByRole('button', { name: 'Ash Cloud: Manage Files' }).click();
		const file = page.waitForEvent('filechooser');
		await page.getByText('Upload a private file…', { exact: true }).click();
		await (await file).setFiles({ name: 'private.txt', mimeType: 'text/plain', buffer: Buffer.from('private') });
		await page.getByRole('dialog').getByRole('button', { name: 'Upload', exact: true }).click();
		await expect.poll(() => writes).toEqual(['PUT /v1/sites/demo', 'POST /v1/files']);
		await page.getByRole('button', { name: 'Disconnect and forget key' }).click();
		await expect(settings).toContainText('No server selected');
	});
});
