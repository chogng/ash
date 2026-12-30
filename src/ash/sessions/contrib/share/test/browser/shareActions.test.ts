import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';

suite('Share chat actions', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	test('Share guides unconfigured clients to Ash Cloud without uploading', async () => {
		const { page } = browserTests;
		const requests: string[] = [];
		await page.route('https://*/v1/**', route => {
			requests.push(route.request().url());
			return route.abort();
		});
		await openSessionsPage(page, 'multiHost&emptyEditorArea&locale=en&themeReply=Local');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await page.locator('.ash-sessions-titlebar-more:visible').click();
		await page.getByRole('menuitem', { name: 'Share chat', exact: true }).click();
		await page.getByRole('button', { name: 'Connect to Ash Cloud', exact: true }).click();
		await expect(page.getByRole('button', { name: 'Enter address', exact: true })).toBeVisible();
		expect(requests).toEqual([]);
	});

	test('Share previews a chat before sharing and reopens the existing link without uploading again', async () => {
		const { page, context } = browserTests;
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		const requests: { method: string; url: string; owner: string; }[] = [];
		await page.route('https://*/v1/**', async route => {
			const request = route.request();
			requests.push({ method: request.method(), url: request.url(), owner: request.headers().authorization });
			const headers = { 'X-Ash-Share-Protocol': '1', 'Access-Control-Expose-Headers': 'X-Ash-Share-Protocol' };
			if (request.method() === 'DELETE') return route.fulfill({ status: 204, headers });
			if (request.method() === 'PATCH') {
				expect(new URL(request.url()).searchParams.get('ttl')).toBe('0');
				expect(request.headers()['if-match']).toBe('a'.repeat(64));
				return route.fulfill({ headers, json: { version: 'a'.repeat(64) } });
			}
			if (request.method() === 'PUT') {
				expect(request.headers()['content-type']).toBe('application/vnd.ash.chat+json');
				expect(new URL(request.url()).searchParams.has('ttl')).toBe(false);
				expect(request.postData()).toContain('Review complete');
			}
			await route.fulfill({ headers, json: { version: 'a'.repeat(64), expiresAt: Date.now() + 7 * 86_400_000 } });
		});
		await openSessionsPage(page, 'multiHost&emptyEditorArea&locale=en&themeReply=Review%20complete');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('ashCloud.serverUrl', 'https://ash-cloud.example.test'));
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		const titlebar = page.locator('[data-part="titlebar"]');
		await expect(titlebar.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
		const more = titlebar.locator('.ash-sessions-titlebar-more:visible');
		const share = page.getByRole('menuitem', { name: 'Share chat', exact: true });
		const dialog = page.getByRole('dialog', { name: 'Share', exact: true });
		await more.click();
		await share.click();
		await expect(dialog.locator('.ash-share-preview-text')).toContainText('Review complete');
		await expect(dialog.getByRole('button', { name: '7 days' })).toBeVisible();
		expect(requests).toHaveLength(0);
		await dialog.getByRole('button', { name: 'Create and copy link', exact: true }).click();
		await expect(dialog.getByRole('button', { name: 'Copy link', exact: true })).toBeVisible();
		await expect(dialog.locator('.ash-share-preview-text')).toBeHidden();
		await expect(dialog.getByRole('button', { name: 'Update shared copy' })).toHaveCount(0);
		const url = requests[0].url.replace('/v1/shares/', '/s/') + '/';
		await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(url);
		await page.keyboard.press('Escape');
		await expect(dialog).toBeHidden();
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('ashCloud.serverUrl', 'https://other-cloud.example.test'));
		await more.click();
		await share.click();
		await expect(dialog.getByRole('button', { name: 'Create and copy link', exact: true })).toBeVisible();
		expect(requests).toHaveLength(1);
		await page.keyboard.press('Escape');
		await expect(dialog).toBeHidden();
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('ashCloud.serverUrl', 'https://ash-cloud.example.test'));
		await more.click();
		await share.click();
		await expect(dialog.getByRole('button', { name: 'Copy link', exact: true })).toBeVisible();
		expect(requests[0].method).toBe('PUT');
		expect(requests[0].url).toContain('/v1/shares/');
		expect(requests[0].owner).toMatch(/^Bearer [a-f0-9]{64}$/u);
		expect(requests.slice(1)).toEqual([{ ...requests[0], method: 'GET' }]);
		await expect(dialog.locator('.ash-share-address')).toHaveText(url);
		await dialog.getByRole('button', { name: /^Expires /u }).click();
		await page.getByText('No expiration', { exact: true }).click();
		await expect(dialog.getByRole('button', { name: 'No expiration' })).toBeVisible();
		await dialog.getByRole('button', { name: 'Stop sharing' }).click();
		await page.getByRole('dialog').filter({ hasText: 'The link will stop working.' }).getByRole('button', { name: 'Stop sharing' }).click();
		await expect(dialog).toBeHidden();
		expect(requests.map(request => request.method)).toEqual(['PUT', 'GET', 'PATCH', 'DELETE']);
	});

	test('Share keeps private chat links in Ash and checks the service before sending the snapshot', async () => {
		const { page, context } = browserTests;
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		const origin = 'https://private.example.test:8877';
		const operations: string[] = [];
		let privateMode = false;
		let reader = '';
		await page.route('https://*/v1/**', async route => {
			const request = route.request();
			operations.push(request.method());
			expect(request.url()).toContain(origin + '/v1/shares/');
			reader = request.headers()['x-ash-share-reader'];
			expect(reader).toMatch(/^[a-f0-9]{64}$/u);
			expect(request.headers().authorization).not.toContain(reader);
			await route.fulfill({
				headers: {
					'X-Ash-Share-Protocol': '1', 'X-Ash-Share-Mode': 'private',
					'Access-Control-Expose-Headers': 'X-Ash-Share-Protocol, X-Ash-Share-Mode',
				},
				json: { version: 'b'.repeat(64), expiresAt: Date.now() + 7 * 86_400_000 },
			});
		});
		await page.route(origin + '/health', async route => {
			operations.push('health');
			await route.fulfill({
				status: 204, headers: {
					'X-Ash-Share-Mode': privateMode ? 'private' : 'public', 'X-Ash-Share-Protocol': '1',
					'Access-Control-Expose-Headers': 'X-Ash-Share-Mode, X-Ash-Share-Protocol',
				}
			});
		});
		await openSessionsPage(page, 'multiHost&emptyEditorArea&locale=en&themeReply=Internal%20reply');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('ashCloud.serverUrl', 'https://private.example.test:8876'));
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('ashCloud.privateChat', true));
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await page.locator('.ash-sessions-titlebar-more:visible').press('Enter');
		await page.getByRole('menuitem', { name: 'Share chat', exact: true }).press('Enter');
		const dialog = page.getByRole('dialog', { name: 'Share', exact: true });
		await expect(dialog).toContainText('access to the private network');
		await expect(dialog).toContainText('Internal reply');
		const create = dialog.getByRole('button', { name: 'Create and copy link' });
		await create.click();
		await expect(dialog).toContainText('The sharing service is unavailable.');
		expect(operations).toEqual(['health']);
		privateMode = true;
		await create.click();
		await expect(dialog.getByRole('button', { name: 'Copy link', exact: true })).toBeVisible();
		await expect(dialog.getByRole('button', { name: /Open link|System share|Update shared copy/u })).toHaveCount(0);
		await expect(dialog).not.toContainText('No sign-in required');
		const url = new URL(await page.evaluate(() => navigator.clipboard.readText()));
		expect(url.protocol).toBe('ash:');
		expect(url.host).toBe('share');
		expect(url.hash).toBe('#' + reader);
		expect(operations).toEqual(['health', 'health', 'PUT']);
	});
});
