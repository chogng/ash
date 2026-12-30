import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pdfFixture, sharingPdf } from '../../../fixtures/pdf.js';
import { SignedExtensionRegistry } from '../../../automation/extensionRegistry.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { expect, test as base } from '../../../automation/test.js';

const distribution = process.env.ASH_PDF_DISTRIBUTION;
const trustedRoot = process.env.ASH_PDF_TRUSTED_ROOT;
const scan = process.env.ASH_TEST_PDF_SCAN;
const stress = process.env.ASPDF_STRESS === '1';

const test = base.extend({
	backendFixture: async ({ testWorkspace }, use) => {
		if (!distribution || !trustedRoot) { throw new Error('Supply a signed PDF test distribution and its trusted root.'); }
		const registry = await SignedExtensionRegistry.createEditor(join(testWorkspace.directory, 'pdf-registry'), distribution, trustedRoot, 'ash.pdf@ash', ['ash', 'marketplace']);
		try { await use(registry); } finally { await registry.close(); }
	},
});
test.skip(!distribution || !trustedRoot || !scan, 'Supply ASH_PDF_DISTRIBUTION, ASH_PDF_TRUSTED_ROOT and ASH_TEST_PDF_SCAN.');
test.use({ electronUserSettings: { 'workbench.locale': 'en', 'screenshot.globalShortcut': false }, useDefaultLanguageServer: false });

test('Installed PDF organizes, compares, fills, recognizes and prepares copies through the desktop reader', { tag: '@electron-app-server' }, async ({ application, workbench, target, testWorkspace, backendFixture }, testInfo) => {
	test.setTimeout(stress ? 900_000 : 300_000);
	if (!('windows' in application)) { throw new Error('Expected Electron'); }
	const registry = backendFixture as SignedExtensionRegistry;
	const page = await workbench.openAgentsWindow(target.kind, 'chat');
	const quick = new QuickAccess(page);
	const source = join(testWorkspace.directory, 'report.pdf');
	const copy = join(testWorkspace.directory, 'report-searchable.pdf');
	const original = await readFile(scan!);
	await writeFile(source, original, { flag: 'wx' });
	await page.locator('[data-action-id="sessions.open.customize"] button').click();
	const customize = page.locator('.ash-customize');
	await customize.getByRole('tab', { name: 'Discover', exact: true }).click();
	await customize.locator('.ash-segmented-control').getByRole('button', { name: 'Plugins', exact: true }).click();
	await customize.getByRole('button', { name: 'PDF', exact: true }).click();
	const detail = customize.locator('.ash-customize-resource-details:visible');
	await detail.getByRole('button', { name: 'Install', exact: true }).click();
	await page.getByRole('dialog', { name: 'Install', exact: true }).getByRole('button', { name: 'Install', exact: true }).click();
	await expect.poll(() => registry.installations(), { timeout: 150_000 }).toMatchObject([{ package: { id: registry.packageId, version: '0.5.0' }, state: 'installed' }]);
	// The installation record can land before the managed servers finish discovery.
	await detail.getByRole('tab', { name: 'Permissions', exact: true }).click();
	const exported = detail.locator('.plugin-tool-row').filter({ has: page.getByText('make_searchable', { exact: true }) });
	await expect(exported).toBeVisible({ timeout: 45_000 });
	await expect(detail.locator('.plugin-tool-row')).toHaveCount(19);
	for (const name of ['compress', 'crop', 'redact', 'sanitize']) {
		await expect(detail.locator('.plugin-tool-row').filter({ has: page.getByText(name, { exact: true }) })).toHaveCount(1);
	}
	await exported.locator('.plugin-tool-name').click();
	await expect(exported.getByText('mcp_ash_pdf_make_searchable', { exact: true })).toBeVisible();
	await testInfo.attach('pdf-permissions', { body: await detail.screenshot(), contentType: 'image/png' });
	await page.locator('[data-action-id="sessions.newSession"] button').click();
	const reader = page.locator('.ash-sessions-pdf-preview:visible');
	const controls = page.locator('.ash-editor-group').filter({ has: reader }).locator('.ash-sessions-pdf-controls');
	const button = (name: string) => reader.getByRole('button', { name, exact: true });
	const chooseTool = async (name: string) => {
		const tab = reader.getByRole('tab', { name, exact: true });
		if (await tab.isVisible()) { await tab.click(); return; }
		await button('More Tabs').click();
		await page.getByRole('menuitem', { name, exact: true }).click();
	};
	const search = reader.getByRole('search', { name: 'Find in PDF' });
	const captureReader = async (name: string) => {
		// Opening a file can leave the Agents window behind the workbench.
		// Capture its own surface without scrolling or activating another window.
		const window = await application.browserWindow(page);
		try {
			const png = await window.evaluate(async host => {
				const image = await host.capturePage(undefined, { stayHidden: true });
				if (image.isEmpty()) { throw new Error('Expected a rendered Agents window'); }
				return image.toPNG().toString('base64');
			});
			await testInfo.attach(name, { body: Buffer.from(png, 'base64'), contentType: 'image/png' });
		} finally { await window.dispose(); }
	};
	const pick = async (path: string) => {
		await application.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, path);
	};
	const open = async (path: string, pages = 2) => {
		await pick(path);
		await quick.runCommand('workbench.action.files.openFile');
		await expect(reader.locator('.ash-sessions-pdf-status')).toHaveText(`Page 1 of ${pages}`);
	};
	const review = reader.locator('.ash-pdf-tool-review:visible');
	const preview = async (summary: string, timeout = 45_000) => {
		await button('Create copy').click();
		const outcome = review.or(reader.locator('.ash-pdf-tools-status.error'));
		await expect(outcome).toBeVisible({ timeout });
		await expect(outcome).toContainText(summary);
		await expect(review.locator('canvas')).toBeVisible();
	};
	const save = async (target: string) => {
		await application.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, target);
		await review.getByRole('button', { name: 'Save copy…' }).click();
		await expect(reader.locator('.ash-pdf-tools-status')).toContainText(`Saved ${basename(target)}`);
	};
	const close = async () => {
		if (await button('Close PDF tools').isVisible()) { await button('Close PDF tools').click(); }
		await quick.runCommand('workbench.action.closeActiveEditor');
		await expect(reader).toHaveCount(0);
	};
	const tools = controls.getByRole('button', { name: 'PDF tools', exact: true });
	const book = join(testWorkspace.directory, 'organized.pdf');
	const count = stress ? 100 : 4;
	const dialogs = await application.evaluateHandle(({ dialog }) => ({ open: dialog.showOpenDialog, save: dialog.showSaveDialog }));
	try {
		await open(source);
		const maximize = page.getByRole('button', { name: 'Maximize Side Panel', exact: true });
		if (await maximize.isVisible()) { await maximize.click(); }
		await tools.click();
		await test.step('Compress the original scan and crop its nonblank page', async () => {
			const smaller = join(testWorkspace.directory, 'compressed.pdf');
			const trimmed = join(testWorkspace.directory, 'cropped.pdf');
			await chooseTool('Compress');
			await expect(reader.getByRole('textbox', { name: 'Source page' })).toHaveValue('1');
			await reader.getByRole('textbox', { name: 'Target size' }).fill('0.024');
			await reader.getByRole('checkbox', { name: 'Allow lower image quality' }).check();
			await preview('Target met');
			await expect(review.locator('.ash-pdf-tool-counter')).toHaveText('1 / 2');
			await captureReader('desktop-compress');
			await save(smaller);
			expect((await stat(smaller)).size).toBeLessThanOrEqual(Math.floor(0.024 * 1024 * 1024));
			await chooseTool('Crop');
			await preview('Cropped 1 of 2 selected pages');
			await expect(review).toContainText('Blank pages left unchanged (2)');
			await captureReader('desktop-crop');
			await save(trimmed);
			expect((await readFile(trimmed, 'latin1'))).toMatch(/\/CropBox\s*\[/);
			expect((await readFile(source)).equals(original)).toBe(true);
			await close();
			await open(smaller);
			await close();
			await open(trimmed);
			await close();
		});
		await test.step('Remove embedded material and permanently redact reviewed text', async () => {
			const sensitive = join(testWorkspace.directory, 'internal.pdf');
			const cleaned = join(testWorkspace.directory, 'cleaned.pdf');
			const redacted = join(testWorkspace.directory, 'redacted.pdf');
			const bytes = sharingPdf(2);
			await writeFile(sensitive, bytes, { flag: 'wx' });
			await open(sensitive);
			await tools.click();
			await chooseTool('Clean up');
			await expect(button('Create copy')).toBeEnabled();
			await reader.getByRole('checkbox', { name: 'All annotations' }).check();
			await preview('Structures before and after cleanup');
			await captureReader('desktop-cleanup');
			await save(cleaned);
			const text = await readFile(cleaned, 'latin1');
			expect(text).toContain('REVIEWTOKEN');
			expect(text).not.toMatch(/INTERNALNOTE|INTERNALLINK|CONFIDENTIALFILE|SENSITIVEXMP|\/OpenAction/);
			await chooseTool('Redact');
			await reader.getByRole('textbox', { name: 'Find text to mark' }).fill('REVIEWTOKEN');
			await button('Mark matches').click();
			await expect(reader.locator('.ash-pdf-tool-redact')).toContainText('Found 2 text matches');
			await preview('Removed 2 areas on 2 pages');
			await captureReader('desktop-redaction');
			await save(redacted);
			const output = await readFile(redacted, 'latin1');
			expect(output).not.toMatch(/REVIEWTOKEN|INTERNALNOTE|INTERNALLINK|CONFIDENTIALFILE|SENSITIVEXMP|\/Font\b/);
			expect(output).toContain('/PageImage');
			expect((await readFile(sensitive)).equals(bytes)).toBe(true);
			await close();
			for (const [file, status] of [[cleaned, '1 of 2'], [redacted, 'No matches']] as const) {
				await open(file);
				await controls.getByRole('button', { name: 'Find in PDF' }).click();
				await search.getByRole('textbox').fill('REVIEWTOKEN');
				await expect(search.getByRole('status')).toContainText(status);
				await close();
			}
			await open(source);
			await tools.click();
		});
		await chooseTool('Searchable PDF');
		await preview('Recognized pages (1)');
		await captureReader('desktop-ocr');
		await save(copy);
		await test.step('Compare the invisible new text with the source image', async () => {
			await chooseTool('Compare');
			await pick(copy);
			await button('Choose a PDF to compare').click();
			await expect(reader.locator('.ash-pdf-compare-summary')).toHaveText('1 changed · 0 added · 0 removed · 1 unchanged', { timeout: 30_000 });
			await expect(reader.locator('.ash-pdf-compare-edits')).toContainText('Text changed');
			await expect(reader.locator('.ash-pdf-compare-edits')).not.toContainText('Appearance changed');
			await button('Clear comparison').click();
		});
		await test.step('Assemble scanned pages and reopen the plan output', async () => {
			await chooseTool('Organize pages');
			const order = reader.locator('.ash-pdf-tool-organize');
			const rows = order.getByRole('option');
			await rows.nth(1).click();
			await button('Remove pages').click();
			for (let i = 1; i < 4; i++) { await button('Duplicate pages').click(); }
			await rows.first().click();
			await rows.nth(3).click({ modifiers: ['Shift'] });
			await expect(order.getByRole('status')).toContainText('4 selected');
			for (let i = 4; i < count; i += 4) { await button('Duplicate pages').click(); }
			await expect(order.getByRole('status')).toContainText(`${count} pages`);
			await preview(`1 / ${count}`);
			await save(book);
			await close();
			await open(book, count);
			await tools.click();
			await chooseTool('Searchable PDF');
			if (stress) {
				await test.step('Cancel a running OCR job and release the private render before retrying', async () => {
					// Wait for the worker to render the scan, beyond the initial UI and
					// snapshot checks. Only observe new scratch paths in the test sandbox.
					const scratch = async () => (await readdir(tmpdir())).filter(name => name.startsWith('ash-pdf-read-'));
					const initial = new Set(await scratch());
					const bytes = (await stat(book)).size;
					await button('Create copy').click();
					let active: string | undefined;
					await expect.poll(async () => {
						for (const name of await scratch()) {
							if (initial.has(name)) { continue; }
							const dir = join(tmpdir(), name);
							const source = await stat(join(dir, 'source.pdf')).catch(() => undefined);
							if (source?.size === bytes && (await stat(join(dir, 'page.png')).catch(() => undefined))?.isFile()) {
								active = name;
								return true;
							}
						}
						return false;
					}, { timeout: 30_000 }).toBe(true);
					await button('Cancel').click();
					await expect(reader.locator('.ash-pdf-tools-status')).toContainText('Operation cancelled.');
					await expect(review).toBeHidden();
					await expect.poll(scratch, { timeout: 15_000 }).not.toContain(active);
					await expect(button('Create copy')).toBeEnabled();
				});
			}
			await preview(`Recognized pages (${count})`, stress ? 650_000 : 45_000);
			await review.getByRole('button', { name: new RegExp(`^Page ${count} ·`) }).click();
			await expect(review.locator('.ash-pdf-tool-counter')).toHaveText(`${count} / ${count}`);
			await expect(review.locator('canvas')).toBeVisible();
			await captureReader('desktop-batch');
			const result = join(testWorkspace.directory, 'batch.pdf');
			await save(result);
			await close();
			await open(result, count);
			await controls.getByRole('button', { name: 'Find in PDF' }).click();
			await search.getByRole('textbox').fill('2026');
			await expect(search.getByRole('status')).toHaveText(`1 of ${count}`, { timeout: 30_000 });
			await search.getByRole('textbox').press('Shift+Enter');
			await expect(search.getByRole('status')).toHaveText(`${count} of ${count}`);
			await expect(reader.locator(`.ash-sessions-pdf-stage[data-page-number="${count}"] .ash-pdf-find-matches .current`).first()).toBeInViewport();
			await close();
		});
		expect((await readFile(source)).equals(original)).toBe(true);
		expect((await readFile(copy)).equals(original)).toBe(false);
		await open(copy);
		await controls.getByRole('button', { name: 'Find in PDF' }).click();
		await search.getByRole('textbox').fill('English Report 2026');
		await expect(search.getByRole('status')).toHaveText('1 of 1 · page 2 may need OCR');
		await expect(reader.locator('.ash-pdf-find-matches .current').first()).toBeInViewport();
		await captureReader('desktop-find');
		await close();
		await test.step('Fill a native form and verify the saved values independently', async () => {
			const form = join(testWorkspace.directory, 'form.pdf');
			const filled = join(testWorkspace.directory, 'filled.pdf');
			const bytes = pdfFixture(2, undefined, undefined, [], false, '300 400', { form: true });
			await writeFile(form, bytes, { flag: 'wx' });
			await open(form);
			await tools.click();
			await chooseTool('Fill form');
			const name = reader.getByRole('textbox', { name: 'Name', exact: true });
			await expect(name).toHaveValue('Initial');
			await name.fill('Ash 2026');
			await preview('Filled fields (1)');
			await save(filled);
			await close();
			await open(filled);
			await tools.click();
			await chooseTool('Fill form');
			await expect(name).toHaveValue('Ash 2026');
			await expect(reader.locator('.ash-pdf-tool-form')).toContainText('Read only');
			expect((await readFile(form)).equals(bytes)).toBe(true);
		});
	} finally {
		await application.evaluate(({ dialog }, previous) => { dialog.showOpenDialog = previous.open; dialog.showSaveDialog = previous.save; }, dialogs);
		await dialogs.dispose();
	}
});
