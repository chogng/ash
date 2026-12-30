import { test, expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, extname } from 'node:path';
import { createInterface } from 'node:readline';
import { pdfFixture as pdf, sharingPdf } from '../../../../test/fixtures/pdf.js';

let binary: string;
let worker: ChildProcessWithoutNullStreams;
const readerFixture = process.env.ASH_TEST_PDF_READER;
let sequence = 0;
const pending = new Map<number, (reply: unknown) => void>();

test.beforeAll(() => {
	test.setTimeout(120000);
	if (process.env.ASH_TEST_PDF_NATIVE) { binary = process.env.ASH_TEST_PDF_NATIVE; return; }
	execFileSync('just', ['test', 'ash-pdf-worker', '--test', 'pdf_process', '--no-run', '--locked'], { timeout: 120000, stdio: 'pipe' });
	binary = globSync('.build/cargo/ci-test/deps/pdf_process-*').filter(path => extname(path) === (process.platform === 'win32' ? '.exe' : '')).sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs)[0]!;
	if (!binary) { throw new Error('Native PDF process fixture was not built'); }
});

test.beforeEach(async ({ page }, info) => {
	const installed = readerFixture && info.title.startsWith('PDF tools installed release');
	worker = installed
		? spawn(resolve(readerFixture!), ['pdf_marketplace_reader_fixture', '--ignored', '--nocapture'], { stdio: 'pipe' })
		: spawn(resolve(binary), ['--fixture'], { stdio: 'pipe' });
	if (installed) { worker.stderr.pipe(process.stderr, { end: false }); }
	const lines = createInterface({ input: worker.stdout });
	lines.on('line', line => {
		if (installed && !line.startsWith('{')) { return; }
		const reply = JSON.parse(line) as { id: number; };
		pending.get(reply.id)?.(reply); pending.delete(reply.id);
	});
	worker.once('exit', () => { for (const complete of pending.values()) { complete({ error: 'The reader fixture stopped.' }); } });
	if (installed) {
		// Installation can outlast a reader RPC on a cold host. Wait for the dispatch
		// loop with an idempotent close before opening the document in the browser.
		expect(await fixtureRequest({ method: 'pdf/close', params: { documentId: 'startup' } })).toMatchObject({ result: null });
	}
	await routePdfFixture(page);
});

function fixtureRequest(request: object): Promise<Record<string, unknown>> {
	return new Promise(resolve => {
		const id = ++sequence;
		pending.set(id, value => resolve(value as Record<string, unknown>));
		worker.stdin.write(JSON.stringify({ ...request, id }) + '\n');
	});
}

async function routePdfFixture(page: Page): Promise<void> {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(), contentType: 'application/pdf' }));
	await page.route('**/__aspdf_local_raster?*', async route => {
		const reference = new URL(route.request().url()).searchParams.get('reference');
		const artifact = reference && /^([a-f0-9]{32})\.([1-9][0-9]{0,19})$/u.exec(reference);
		if (!artifact) { return route.fulfill({ status: 400 }); }
		let body: Buffer;
		try { body = readFileSync(resolve(tmpdir(), `ash-pdf-${artifact[1]}`, `page-${artifact[2]}.rgba`)); }
		catch { return route.fulfill({ status: 404 }); }
		await route.fulfill({ body, contentType: 'application/octet-stream' });
	});
	await page.route('**/__aspdf_rpc', async route => {
		const request = route.request().postDataJSON();
		const reply = await fixtureRequest(request);
		await route.fulfill({ json: { ...reply, id: request.id } });
	});
}

test.afterEach(async ({ page }) => {
	await page.evaluate(() => window.aspdfTest?.dispose()).catch(() => undefined);
	worker.stdin.end();
	await new Promise<void>(resolve => { if (worker.exitCode !== null) { resolve(); } else { worker.once('exit', () => resolve()); } });
	pending.clear();
});

async function openPdfTools(page: Page, bytes: Buffer, ide = false): Promise<void> {
	await page.setViewportSize({ width: 1200, height: 840 });
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: bytes, contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?regions=2&tools');
	await page.waitForFunction(() => !!window.aspdfTest);
	if (ide) { await page.locator('#viewer').evaluate(viewer => viewer.classList.remove('ash-sessions-window')); }
	await page.evaluate(() => window.aspdfTest.open());
	const tools = page.getByRole('button', { name: 'PDF tools', exact: true });
	await expect(tools).toBeEnabled({ timeout: 15000 });
	await tools.click();
	const icon = tools.locator(ide ? '.ash-icon-layout' : '.ash-icon-layout-grid');
	await expect(icon).toHaveCSS('font-family', ide ? '"Ash UI Icons"' : '"Ash UI Variable"');
	await expect(page.getByRole('tab', { name: 'Organize pages' })).toBeVisible();
}

test('PDF tools keep page instances, selection, blank orientation and undo separate from annotations', async ({ page }, testInfo) => {
	await openPdfTools(page, pdf(180, 2));
	const panel = page.locator('.ash-pdf-tool-organize');
	const items = panel.getByRole('option');
	const action = (name: string) => panel.getByRole('button', { name, exact: true });
	await expect(panel.locator('.ash-pdf-plan-page').first()).toBeVisible();
	expect(await panel.locator('.ash-pdf-plan-page').count()).toBeLessThan(30);
	await items.nth(1).click();
	await action('Duplicate pages').click();
	await action('Rotate 90° clockwise').click();
	await expect(items.nth(1)).toContainText('Page 2 · 0°');
	await expect(items.nth(2)).toContainText('Page 2 · 90°');
	await action('Insert blank page').click();
	await expect(items.nth(3)).toContainText('300 × 600 pt');
	await action('Move up').click();
	await expect(items.nth(2)).toContainText('Blank page');
	await action('Undo').click();
	await expect(items.nth(3)).toContainText('Blank page');
	await action('Redo').click();
	await action('Remove pages').click();
	await expect(items.nth(2)).toContainText('Page 2 · 90°');
	await items.first().click();
	await page.keyboard.press('Alt+ArrowDown');
	await expect(items.nth(1)).toContainText('Page 1 · 0°');
	await items.nth(2).click({ modifiers: ['Shift'] });
	await expect(panel.getByRole('status')).toContainText('2 selected');
	await action('Rotate 90° clockwise').click();
	await expect(items.nth(1)).toContainText('Page 1 · 90°');
	await expect(items.nth(2)).toContainText('Page 2 · 180°');
	await page.keyboard.press('Escape');
	await expect(panel).toBeHidden();
	expect(await page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
	await page.getByRole('button', { name: 'PDF tools', exact: true }).click();
	await expect(panel.getByRole('status')).toContainText('181 pages');
	await expect(panel.locator('canvas')).toBeVisible();
	await testInfo.attach('organized-pages', { body: await page.screenshot(), contentType: 'image/png' });
	await page.evaluate(() => window.aspdfTest.resize(390, 660));
	await expect(action('Create copy')).toBeInViewport();
	await expect(items.nth(1)).toBeInViewport();
});

test('PDF tools validate page ranges, cancel long operations and tolerate a missing package', async ({ page }) => {
	let cancelled = '';
	let operation = '';
	let finish!: () => void;
	const gate = new Promise<void>(resolve => { finish = resolve; });
	await page.route('**/__aspdf_rpc', async route => {
		const { id, method, params } = route.request().postDataJSON();
		if (method === 'pdf/process') {
			if (!operation) {
				operation = params.operationId;
				expect(params.operation).toEqual({ kind: 'makeSearchable', pages: [1, 2, 5], language: 'chi_sim+eng', includeMixed: true });
				await gate;
			}
			return route.fulfill({ json: { id, result: { kind: 'unavailable' } } });
		}
		if (method === 'pdf/cancelRender' && params.operationId === operation) { cancelled = operation; finish(); }
		return route.fallback();
	});
	await openPdfTools(page, pdf(105));
	await page.getByRole('tab', { name: 'Searchable PDF' }).click();
	const range = page.getByRole('textbox', { name: 'Pages to recognize' });
	const create = page.getByRole('button', { name: 'Create copy' });
	for (const invalid of ['', '5-1', '2,0', '1–101', '106', '10,']) {
		await range.fill(invalid);
		await expect(create).toBeDisabled();
	}
	await range.fill('1-2, 2, 5');
	await page.getByRole('checkbox', { name: /Include scans/ }).check();
	await create.click();
	await expect.poll(() => !!operation).toBe(true);
	await page.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect.poll(() => cancelled).toBe(operation);
	await expect(page.locator('.ash-pdf-tools-status')).toContainText('cancelled');
	await create.click();
	await expect(page.locator('.ash-pdf-tools-status')).toContainText('Install or enable');
	await expect(range).toHaveValue('1-2, 2, 5');
	await page.keyboard.press('Escape');
	await expect(page.locator('.ash-pdf-tools')).toBeHidden();
	await expect(page.locator('.ash-sessions-pdf-page:visible').first()).toBeVisible();
});

test('PDF tools refuse stale and dirty revisions, and close a copy arriving after cancellation', async ({ page }) => {
	let finish!: () => void;
	const gate = new Promise<void>(resolve => { finish = resolve; });
	let pendingOperation = '';
	let retired = false;
	await page.route('**/__aspdf_rpc', async route => {
		const { id, method, params } = route.request().postDataJSON();
		if (method === 'pdf/process') {
			pendingOperation = params.operationId;
			await gate;
			return route.fulfill({
				json: {
					id, result: {
						kind: 'copy', documentId: 'aborted', pageCount: 2, bytes: 100, sha256: '0'.repeat(64),
						verification: { warnings: [], ocrPages: [], skippedPages: [], filledFields: [], skippedFields: [] }
					}
				}
			});
		}
		if (method === 'pdf/cancelRender' && params.operationId === pendingOperation) { finish(); }
		if (method === 'pdf/close' && params.documentId === 'aborted') { retired = true; }
		return route.fallback();
	});
	await openPdfTools(page, pdf());
	const create = page.getByRole('button', { name: 'Create copy' });
	await create.click();
	await expect.poll(() => !!pendingOperation).toBe(true);
	await page.keyboard.press('Escape');
	await expect.poll(() => retired).toBe(true);
	await page.evaluate(() => window.aspdfTest.externalWrite());
	await create.click();
	await expect(page.locator('.ash-pdf-tools-status')).toContainText('changed');
	await expect(page.locator('.ash-pdf-tool-review')).toBeHidden();
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Add note', exact: true }).click();
	await expect.poll(() => page.evaluate(() => window.aspdfTest.dirty())).toBe(true);
	await page.getByRole('button', { name: 'PDF tools', exact: true }).click();
	await expect(page.locator('.ash-pdf-tools')).toBeHidden();
	await expect.poll(() => page.evaluate(() => window.aspdfTest.warnings())).toContain('Save the PDF changes before using this tool.');
});

test.describe('Installed PDF reader and extension', () => {
	test.skip(!readerFixture, 'Requires the installed Ash PDF reader fixture');
	test.setTimeout(150000);

	test('PDF tools installed release exports interleaved pages and compares the saved revisions', async ({ page }, testInfo) => {
		await openPdfTools(page, pdf(2));
		const revision = pdf(3, undefined, undefined, [], false, '300 400', { markerPage: 2 });
		await page.evaluate(bytes => window.aspdfTest.revision(bytes), [...revision]);
		const panel = page.locator('.ash-pdf-tool-organize');
		const buttons = (name: string) => page.getByRole('button', { name, exact: true });
		await buttons('Add PDFs').click();
		await expect(panel.getByRole('status')).toContainText('5 pages');
		const items = panel.getByRole('option');
		await items.nth(3).click();
		await buttons('Move up').click();
		await buttons('Move up').click();
		await buttons('Duplicate pages').click();
		await buttons('Rotate 90° clockwise').click();
		await buttons('Insert blank page').click();
		await expect(panel.getByRole('status')).toContainText('7 pages');
		await expect(items.nth(1)).toContainText('revision.pdf');
		await items.nth(1).click();
		await expect(panel.locator('.ash-pdf-tool-preview canvas:visible')).toHaveCount(1);
		await testInfo.attach('page-plan', { body: await page.screenshot(), contentType: 'image/png' });
		await buttons('Create copy').click();
		const review = page.locator('.ash-pdf-tool-review');
		await expect(review).toBeVisible({ timeout: 30000 });
		await expect(review.locator('.ash-pdf-tool-counter')).toHaveText('1 / 7');
		await page.evaluate(() => window.aspdfTest.saveTarget('cancel'));
		await buttons('Save copy…').click();
		await expect(review).toBeVisible();
		await page.evaluate(() => window.aspdfTest.saveTarget('source'));
		await buttons('Save copy…').click();
		await expect(page.locator('.ash-pdf-tools-status.error')).toBeVisible();
		expect(await page.evaluate(() => window.aspdfTest.saved())).toEqual({ changed: false, pdf: true });
		await page.evaluate(() => window.aspdfTest.saveTarget('copy'));
		await buttons('Save copy…').click();
		await expect(page.locator('.ash-pdf-tools-status')).toContainText('Saved review-copy.pdf');
		await page.getByRole('tab', { name: 'Compare', exact: true }).click();
		await buttons('Choose a PDF to compare').click();
		await expect(page.locator('.ash-pdf-compare-summary')).toHaveText('0 changed · 1 added · 0 removed · 2 unchanged', { timeout: 30000 });
		await expect(page.locator('.ash-pdf-compare-edits')).toContainText('Unique marker');
		await expect(page.locator('.ash-pdf-tool-compare .ash-pdf-tool-regions > span')).toHaveCount(1);
		await page.getByRole('checkbox', { name: 'Highlight changes' }).uncheck();
		await expect(page.locator('.ash-pdf-tool-compare .ash-pdf-tool-regions > span')).toHaveCount(0);
		await page.evaluate(bytes => window.aspdfTest.revision(bytes), [...pdf(2, undefined, 'BT /F1 18 Tf 30 220 Td (aspdf revised review) Tj ET')]);
		await buttons('Choose a PDF to compare').click();
		await expect(page.locator('.ash-pdf-compare-summary')).toContainText('2 changed', { timeout: 30000 });
		await page.getByRole('checkbox', { name: 'Highlight changes' }).check();
		await expect(page.locator('.ash-pdf-diff-old').first()).toContainText('native');
		await expect(page.locator('.ash-pdf-diff-new').first()).toContainText('revised');
		await buttons('Next change').click();
		await expect(page.locator('.ash-pdf-compare-navigation .ash-pdf-tool-counter')).toHaveText('2 / 2');
		await expect(page.locator('.ash-pdf-compare-pages canvas:visible')).toHaveCount(2);
		await testInfo.attach('comparison', { body: await page.screenshot(), contentType: 'image/png' });
		await buttons('Clear comparison').click();
		await expect(page.locator('.ash-pdf-compare-edits')).toBeEmpty();
		await expect(buttons('Next change')).toBeDisabled();
		await expect(page.locator('.ash-pdf-compare-pages canvas:visible')).toHaveCount(1);
		await page.getByRole('tab', { name: 'Organize pages' }).click();
		await buttons('Reset plan').click();
		await expect(panel.getByRole('status')).toContainText('2 pages');
		await expect(items.nth(1)).toContainText('review.pdf');
		await page.evaluate(() => window.aspdfTest.open(false, 'review-copy.pdf'));
		await expect(page.locator('.ash-sessions-pdf-status')).toHaveText('Page 1 of 7');
		await buttons('Find in PDF').click();
		const find = page.getByRole('search', { name: 'Find in PDF' });
		await find.getByRole('textbox').fill('Unique marker');
		await expect(find.getByRole('status')).toHaveText('1 of 2 · page 4 may need OCR');
	});

	test('PDF tools installed release fills native fields and reopens their saved values', async ({ page }, testInfo) => {
		await openPdfTools(page, pdf(2, undefined, undefined, [], false, '300 400', { form: true }));
		const tab = page.getByRole('tab', { name: 'Fill form' });
		await tab.click();
		const name = page.getByRole('textbox', { name: 'Name', exact: true });
		await expect(name).toHaveValue('Initial', { timeout: 30000 });
		await expect(page.locator('.ash-pdf-tool-form')).toContainText('Read only');
		await name.fill('');
		await expect(page.getByRole('button', { name: 'Create copy' })).toBeDisabled();
		await name.fill('Ash 2026');
		await page.getByRole('tab', { name: 'Compare', exact: true }).click();
		await tab.click();
		await expect(name).toHaveValue('Ash 2026');
		await expect(page.locator('.ash-pdf-tool-form .ash-pdf-tool-regions > span')).toBeVisible();
		await page.getByRole('button', { name: 'Create copy' }).click();
		await expect(page.locator('.ash-pdf-tool-review')).toContainText('Filled fields (1)', { timeout: 30000 });
		await expect(page.locator('.ash-pdf-tool-review canvas')).toBeVisible();
		await testInfo.attach('form-preview', { body: await page.screenshot(), contentType: 'image/png' });
		await page.getByRole('button', { name: 'Save copy…' }).click();
		await expect(page.locator('.ash-pdf-tools-status')).toContainText('Saved');
		expect((await page.evaluate(() => window.aspdfTest.saved())).changed).toBe(false);
		await page.evaluate(() => window.aspdfTest.open(false, 'review-copy.pdf'));
		await page.getByRole('button', { name: 'PDF tools', exact: true }).click();
		await tab.click();
		await expect(name).toHaveValue('Ash 2026');
	});

	test('PDF tools installed release navigates changes across comparison batches in both directions', async ({ page }) => {
		await openPdfTools(page, pdf(41));
		const revision = pdf(41, undefined, 'BT /F1 18 Tf 30 220 Td (aspdf revised review) Tj ET', [], false, '300 400', { markerPage: 41 });
		await page.evaluate(bytes => window.aspdfTest.revision(bytes), [...revision]);
		await page.getByRole('tab', { name: 'Compare', exact: true }).click();
		const panel = page.locator('.ash-pdf-tool-compare');
		await panel.getByRole('button', { name: 'Choose a PDF to compare' }).click();
		await expect(panel.getByRole('status')).toContainText('41 changed', { timeout: 60_000 });
		const next = panel.getByRole('button', { name: 'Next change' });
		const previous = panel.getByRole('button', { name: 'Previous change' });
		const counter = panel.locator('.ash-pdf-compare-navigation .ash-pdf-tool-counter');
		await expect(previous).toBeDisabled();
		for (let i = 1; i < 41; i++) { await next.click(); }
		await expect(counter).toHaveText('41 / 41', { timeout: 60_000 });
		await expect(next).toBeDisabled();
		await expect(panel.locator('.ash-pdf-compare-edits')).toContainText('Unique marker');
		await expect(panel.locator('.ash-pdf-tool-regions > span')).toHaveCount(2);
		await previous.click();
		await expect(counter).toHaveText('40 / 41');
		await expect(panel.locator('.ash-pdf-compare-pages')).toContainText('revision.pdf · Page 40');
		await expect(panel.locator('.ash-pdf-compare-edits')).toContainText('revised');
		await expect(panel.locator('.ash-pdf-tool-regions > span').first()).toBeVisible();
		await next.click();
		await expect(counter).toHaveText('41 / 41');
		await expect(panel.locator('.ash-pdf-compare-pages')).toContainText('revision.pdf · Page 41');
		await expect(panel.locator('.ash-pdf-compare-edits')).toContainText('Page size changed');
	});

	test('PDF tools installed release preserves choices, radio and checkbox states and multiline text', async ({ page }, testInfo) => {
		await openPdfTools(page, pdf(2, undefined, undefined, [], false, '300 400', { form: 'controls' }));
		const tab = page.getByRole('tab', { name: 'Fill form' });
		await tab.click();
		const panel = page.locator('.ash-pdf-tool-form');
		const consent = panel.getByRole('checkbox', { name: 'Consent' });
		const city = panel.getByRole('combobox', { name: 'City' });
		const method = panel.getByRole('combobox', { name: 'Method' });
		const notes = panel.getByRole('textbox', { name: 'Notes' });
		await expect(city).toContainText('London', { timeout: 30_000 });
		await expect(method).toContainText('Email');
		await consent.check();
		await city.click();
		await page.getByRole('option', { name: 'Berlin' }).click();
		await method.click();
		await page.keyboard.press('End');
		await page.keyboard.press('Enter');
		await expect(method).toContainText('Phone');
		await notes.fill('First line\nAsh \u6587\u6863');
		await expect(panel.getByRole('status')).toHaveText('4 fields changed');
		await panel.getByRole('button', { name: 'Create copy' }).click();
		const review = page.locator('.ash-pdf-tool-review');
		await expect(review).toContainText('Filled fields (4)', { timeout: 30_000 });
		await expect(review.locator('.ash-pdf-tool-counter')).toHaveText('2 / 2');
		await expect(review.locator('canvas')).toBeVisible();
		await testInfo.attach('form-controls', { body: await page.screenshot(), contentType: 'image/png' });
		await review.getByRole('button', { name: 'Save copy…' }).click();
		await expect(page.locator('.ash-pdf-tools-status')).toContainText('Saved');
		expect((await page.evaluate(() => window.aspdfTest.saved())).changed).toBe(false);
		await page.evaluate(() => window.aspdfTest.open(false, 'review-copy.pdf'));
		await page.getByRole('button', { name: 'PDF tools', exact: true }).click();
		await tab.click();
		await expect(consent).toBeChecked({ timeout: 30_000 });
		await expect(city).toContainText('Berlin');
		await expect(method).toContainText('Phone');
		await expect(notes).toHaveValue('First line\nAsh \u6587\u6863');
	});

	test('PDF tools installed release keeps field drafts and saved values across form batches', async ({ page }) => {
		await openPdfTools(page, pdf(100, undefined, undefined, [], false, '300 400', { form: 'allPages' }));
		const tab = page.getByRole('tab', { name: 'Fill form' });
		await tab.click();
		const panel = page.locator('.ash-pdf-tool-form');
		const name = panel.getByRole('textbox', { name: 'Name', exact: true });
		const last = panel.getByRole('textbox', { name: 'Page 100', exact: true });
		const next = panel.getByRole('button', { name: 'Next fields' });
		const previous = panel.getByRole('button', { name: 'Previous fields' });
		await expect(panel).toContainText('Fields 1–100 of 101', { timeout: 30_000 });
		await expect(previous).toBeDisabled();
		await name.fill('First part');
		await next.click();
		await expect(panel).toContainText('Fields 101–101 of 101', { timeout: 30_000 });
		await expect(panel).toContainText('Original · Page 100');
		await expect(next).toBeDisabled();
		await last.fill('Last part');
		await previous.click();
		await expect(name).toHaveValue('First part');
		await expect(panel.getByRole('status')).toHaveText('2 fields changed');
		await panel.getByRole('button', { name: 'Create copy' }).click();
		await expect(page.locator('.ash-pdf-tool-review')).toContainText('Filled fields (2)', { timeout: 30_000 });
		await page.getByRole('button', { name: 'Save copy…' }).click();
		await expect(page.locator('.ash-pdf-tools-status')).toContainText('Saved');
		expect((await page.evaluate(() => window.aspdfTest.saved())).changed).toBe(false);
		await page.evaluate(() => window.aspdfTest.open(false, 'review-copy.pdf'));
		await page.getByRole('button', { name: 'PDF tools', exact: true }).click();
		await tab.click();
		await expect(name).toHaveValue('First part', { timeout: 30_000 });
		await next.click();
		await expect(last).toHaveValue('Last part', { timeout: 30_000 });
	});

	test('PDF tools installed release keeps signed fields read-only in the localized narrow reader', async ({ page }, testInfo) => {
		const bytes = pdf(2, undefined, undefined, [], false, '300 400', { form: true, signed: true });
		const messages: Record<string, string> = JSON.parse(readFileSync('extensions/pdf-preview/browser/l10n/zh-CN/reader.json', 'utf8')).ash;
		const label = (key: string) => messages['sessions.pdfPreview.tools.' + key]!;
		await page.setViewportSize({ width: 440, height: 760 });
		await page.route('**/__aspdf_bytes', route => route.fulfill({ body: bytes, contentType: 'application/pdf' }));
		await page.goto('/pdfPreview.html?regions=2&tools&locale=zh-CN');
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(() => window.aspdfTest.open());
		await page.getByRole('button', { name: label('title'), exact: true }).click();
		for (const key of ['organize', 'compare', 'ocr']) {
			await expect(page.getByRole('tab', { name: label(key), exact: true })).toBeVisible();
		}
		await page.getByRole('tab', { name: label('form') }).click();
		const panel = page.locator('.ash-pdf-tool-form');
		await expect(panel).toContainText(label('restricted'), { timeout: 30_000 });
		await expect(panel).toContainText('Initial');
		await expect(panel).toContainText(label('signature'));
		await expect(panel.getByRole('textbox')).toHaveCount(0);
		await expect(panel.getByRole('button', { name: label('create') })).toBeDisabled();
		await expect(panel.getByRole('button', { name: label('create') })).toBeInViewport();
		await testInfo.attach('protected-form-zh', { body: await page.screenshot(), contentType: 'image/png' });
		expect(await page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
	});

	test('PDF tools installed release creates a searchable bilingual scan and finds and copies the new layer', async ({ page, context }, testInfo) => {
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		const bytes = readFileSync(process.env.ASH_TEST_PDF_SCAN!);
		await openPdfTools(page, bytes);
		await page.getByRole('tab', { name: 'Searchable PDF' }).click();
		await page.getByRole('button', { name: 'Create copy' }).click();
		const review = page.locator('.ash-pdf-tool-review');
		await expect(review).toContainText('Recognized pages (1)', { timeout: 60000 });
		await expect(review).toContainText('Page 2 unchanged');
		await expect(review.locator('canvas')).toBeVisible();
		await testInfo.attach('ocr-preview', { body: await page.screenshot(), contentType: 'image/png' });
		await page.getByRole('button', { name: 'Save copy…' }).click();
		await expect(page.locator('.ash-pdf-tools-status')).toContainText('Saved');
		expect((await page.evaluate(() => window.aspdfTest.saved())).changed).toBe(false);
		await page.evaluate(() => window.aspdfTest.open(false, 'review-copy.pdf'));
		await page.getByRole('button', { name: 'Find in PDF' }).click();
		const find = page.getByRole('search', { name: 'Find in PDF' });
		for (const query of ['English Report 2026', '\u4e2d\u6587\u6d4b\u8bd5']) {
			await find.getByRole('textbox').fill(query);
			await expect(find.getByRole('status')).toHaveText('1 of 1 · page 2 may need OCR');
			await expect(page.locator('.ash-pdf-find-matches .current').first()).toBeInViewport();
		}
		await page.keyboard.press('Escape');
		const layer = page.locator('.ash-sessions-pdf-text-content:not([inert])').filter({ hasText: '2026' });
		await layer.evaluate(element => element.ownerDocument.getSelection()!.selectAllChildren(element));
		await page.getByRole('toolbar', { name: 'PDF selection actions' }).getByRole('button', { name: 'Copy', exact: true }).click();
		const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
		await expect.poll(clipboard).toContain('English Report 2026');
		await expect.poll(clipboard).toContain('\u4e2d\u6587\u6d4b\u8bd5');
	});
});

test('PDF tools drag a selection, copy on Alt-drag and reset without editing the original', async ({ page }) => {
	await openPdfTools(page, pdf(5), true);
	const panel = page.locator('.ash-pdf-tool-organize');
	const items = panel.getByRole('option');
	const buttons = (name: string) => panel.getByRole('button', { name, exact: true });
	const drag = async (from: number, to: number) => {
		const a = (await items.nth(from).boundingBox())!;
		const b = (await items.nth(to).boundingBox())!;
		await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
		await page.mouse.down();
		await page.mouse.move(b.x + b.width / 2, b.y + b.height * (from < to ? 0.85 : 0.15), { steps: 12 });
		await page.mouse.up();
	};
	await items.first().click();
	await items.nth(1).click({ modifiers: ['Shift'] });
	await drag(0, 3);
	await expect(items.nth(0)).toContainText('Page 3');
	await expect(items.nth(2)).toContainText('Page 1');
	await expect(items.nth(3)).toContainText('Page 2');
	await expect(panel.getByRole('status')).toContainText('2 selected · 5 pages');
	await page.keyboard.down('Alt');
	try { await drag(2, 0); } finally { await page.keyboard.up('Alt'); }
	await expect(items.first()).toContainText('Page 1');
	await expect(panel.getByRole('status')).toContainText('2 selected · 7 pages');
	await buttons('Undo').click();
	await expect(items.first()).toContainText('Page 3');
	await buttons('Reset plan').click();
	await expect(buttons('Undo')).toBeDisabled();
	await expect(buttons('Redo')).toBeDisabled();
	await expect(items.first()).toContainText('Page 1');
	expect(await page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
});

test('PDF tools reject a copy if reopened bytes or page count differ from the verified export', async ({ page }) => {
	const payload = pdf(2);
	const digest = createHash('sha256').update(payload).digest('hex');
	let results = 0;
	let releases = 0;
	await page.route('**/__aspdf_rpc', async route => {
		const { id, method, params } = route.request().postDataJSON();
		if (method === 'pdf/process') {
			results++;
			return route.fulfill({
				json: {
					id, result: {
						kind: 'copy', documentId: 'inconsistent', bytes: payload.length,
						sha256: results === 1 ? '0'.repeat(64) : digest, pageCount: results === 1 ? 2 : 3,
						verification: { warnings: [], ocrPages: [], skippedPages: [], filledFields: [], skippedFields: [] }
					}
				}
			});
		}
		if (params.documentId === 'inconsistent') {
			if (method === 'pdf/read') { return route.fulfill({ json: { id, result: { dataBase64: payload.toString('base64'), eof: true } } }); }
			if (method === 'pdf/close') { releases++; return route.fulfill({ json: { id, result: null } }); }
		}
		return route.fallback();
	});
	await openPdfTools(page, pdf(2));
	for (let count = 1; count <= 2; count++) {
		await page.getByRole('button', { name: 'Create copy' }).click();
		await expect.poll(() => releases).toBe(count);
		await expect(page.locator('.ash-pdf-tools-status')).toContainText('unexpected result');
		await expect(page.locator('.ash-pdf-tool-review')).toBeHidden();
	}
	expect(await page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
});

async function createPreparedCopy(page: Page, confirmation: string) {
	const review = page.locator('.ash-pdf-tool-review');
	await page.getByRole('button', { name: 'Create copy', exact: true }).click();
	const outcome = review.or(page.locator('.ash-pdf-tools-status.error'));
	await expect(outcome).toBeVisible({ timeout: 45_000 });
	await expect(outcome).toContainText(confirmation);
	await expect(review.locator('canvas')).toBeVisible();
	return review;
}

async function savePreparedCopy(page: Page) {
	await page.getByRole('button', { name: 'Save copy…' }).click();
	await expect(page.locator('.ash-pdf-tools-status')).toContainText('Saved review-copy.pdf');
	expect(await page.evaluate(() => window.aspdfTest.saved())).toEqual({ changed: false, pdf: true });
	const bytes = Buffer.from(await page.evaluate(() => window.aspdfTest.copyBytes()));
	expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
	await page.evaluate(() => window.aspdfTest.open(false, 'review-copy.pdf'));
	return bytes;
}

async function dragArea(page: Page, x: number, y: number, width: number, height: number, cancel = false) {
	const sheet = page.locator('.ash-pdf-tool-sheet.can-draw:visible');
	await expect(sheet).toBeVisible();
	const rect = (await sheet.boundingBox())!;
	await page.mouse.move(rect.x + rect.width * x, rect.y + rect.height * y);
	await page.mouse.down();
	await page.mouse.move(rect.x + rect.width * (x + width), rect.y + rect.height * (y + height), { steps: 6 });
	if (cancel) { await page.keyboard.press('Escape'); }
	await page.mouse.up();
}

test.describe('PDF preparation with the installed extension', () => {
	test.skip(!readerFixture, 'Requires the installed Ash PDF reader fixture');
	test.setTimeout(150000);

	test('PDF tools installed release prepares a verified smaller scan and reports a missed target', async ({ page }, testInfo) => {
		const input = readFileSync(process.env.ASH_TEST_PDF_SCAN!);
		await openPdfTools(page, input, true);
		await page.getByRole('tab', { name: 'Compress', exact: true }).click();
		await expect(page.getByRole('textbox', { name: 'Source page' })).toHaveValue('1');
		const target = page.getByRole('textbox', { name: 'Target size' });
		const lossy = page.getByRole('checkbox', { name: 'Allow lower image quality' });
		await expect(lossy).not.toBeChecked();
		await target.fill('65');
		await expect(page.getByRole('button', { name: 'Create copy' })).toBeDisabled();
		await target.fill('0.001');
		await createPreparedCopy(page, 'Target missed');
		await page.getByRole('button', { name: 'Back', exact: true }).click();
		await target.fill('0.024');
		await lossy.check();
		const review = await createPreparedCopy(page, 'Target met');
		await expect(review).toContainText('Image quality was reduced');
		await expect(review.locator('.ash-pdf-tool-counter')).toHaveText('1 / 2');
		await expect(review.locator('canvas')).toBeVisible();
		await review.getByRole('button', { name: 'Zoom to 2×' }).click();
		await expect.poll(() => review.locator('canvas').evaluate((node: HTMLCanvasElement) => Math.max(node.width, node.height))).toBe(2048);
		await review.getByRole('button', { name: 'Fit page' }).click();
		await testInfo.attach('compress-review', { body: await page.screenshot(), contentType: 'image/png' });
		const copy = await savePreparedCopy(page);
		expect(copy.length).toBeLessThanOrEqual(Math.floor(0.024 * 1024 * 1024));
		expect(copy.length).toBeLessThan(input.length);
	});

	test('PDF tools installed release prepares a sampled batch crop and preserves unselected pages', async ({ page }, testInfo) => {
		await openPdfTools(page, pdf(16));
		await page.getByRole('tab', { name: 'Crop', exact: true }).click();
		const panel = page.locator('.ash-pdf-tool-crop');
		const range = panel.getByRole('textbox', { name: 'Pages to crop' });
		const create = panel.getByRole('button', { name: 'Create copy' });
		await range.fill('17');
		await expect(create).toBeDisabled();
		await range.fill('2-16');
		await expect(panel.getByRole('textbox', { name: 'Source page' })).toHaveValue('2');
		await panel.getByRole('checkbox', { name: 'Detect margins on each page' }).uncheck();
		await panel.getByRole('button', { name: 'Compare margins' }).click();
		await expect(panel).toContainText('Showing 12 of 15 pages overlaid', { timeout: 15000 });
		await expect(panel.locator('.ash-pdf-page-overlap')).toBeVisible();
		await dragArea(page, 0.1, 0.1, 0.75, 0.7);
		const value = (name: string) => panel.getByRole('textbox', { name, exact: true });
		expect(Number(await value('Width (%)').inputValue())).toBeCloseTo(75, 0);
		await value('Width (%)').fill('97');
		await expect(create).toBeDisabled();
		await expect(value('Width (%)')).toHaveAttribute('aria-invalid', 'true');
		await dragArea(page, 0.1, 0.1, 0.8, 0.7);
		await expect(value('Width (%)')).toHaveAttribute('aria-invalid', 'false');
		await expect(create).toBeEnabled();
		for (const [name, text] of Object.entries({ 'Left (%)': '10', 'Top (%)': '10', 'Width (%)': '80', 'Height (%)': '70' })) { await value(name).fill(text); }
		await testInfo.attach('manual-crop', { body: await page.screenshot(), contentType: 'image/png' });
		await panel.getByRole('button', { name: 'Previous page' }).click();
		await expect(panel).toContainText('outside the selection');
		await expect(panel.locator('.ash-pdf-page-overlap')).toHaveCount(0);
		const review = await createPreparedCopy(page, 'Cropped 15 of 15 selected pages');
		await expect(review).toContainText('Hidden content can be recovered');
		await expect(review.locator('.ash-pdf-tool-counter')).toHaveText('2 / 16');
		const copy = await savePreparedCopy(page);
		const boxes = [...copy.toString('latin1').matchAll(/\/CropBox\s*\[([^\]]+)\]/g)];
		expect(boxes).toHaveLength(15);
		for (const box of boxes) {
			const values = box[1].trim().split(/\s+/).map(Number);
			expect(values).toHaveLength(4);
			[30, 80, 270, 360].forEach((value, i) => expect(values[i]).toBeCloseTo(value, 3));
		}
		const sizes = await page.evaluate(() => window.aspdfTest.pageSizes());
		expect(sizes).toHaveLength(16);
		expect(sizes[0]).toEqual([300, 400]);
		for (const [width, height] of sizes.slice(1)) {
			expect(width).toBeCloseTo(240, 3);
			expect(height).toBeCloseTo(280, 3);
		}
	});

	test('PDF tools installed release prepares a public copy using native search and manual masks', async ({ page }, testInfo) => {
		const operations: Record<string, unknown>[] = [];
		page.on('request', request => {
			if (request.url().endsWith('/__aspdf_rpc') && request.postDataJSON().method === 'pdf/process') { operations.push(request.postDataJSON().params.operation); }
		});
		await openPdfTools(page, sharingPdf());
		await page.getByRole('tab', { name: 'Redact', exact: true }).click();
		const panel = page.locator('.ash-pdf-tool-redact');
		const control = (name: string) => panel.getByRole('button', { name, exact: true });
		await expect(control('Create copy')).toBeDisabled();
		await dragArea(page, 0.25, 0.2, 0.45, 0.12, true);
		await expect(control('Create copy')).toBeDisabled();
		const query = panel.getByRole('textbox', { name: 'Find text to mark' });
		await query.fill('reviewtoken');
		await query.press('Enter');
		await expect(panel).toContainText('Found 3 text matches');
		await expect(query).toHaveValue('');
		await expect(panel.locator('.ash-pdf-tool-regions > span')).toHaveCount(1);
		await testInfo.attach('search-masks', { body: await page.screenshot(), contentType: 'image/png' });
		await control('Next area').click();
		await expect(panel).toContainText('Area 2 of 3');
		await dragArea(page, 0.7, 0.25, 0.2, 0.1);
		await expect(panel).toContainText('Area 4 of 4');
		await control('Undo').click();
		await expect(panel).toContainText('Area 2 of 3');
		await control('Redo').click();
		await control('Remove mark').click();
		await expect(panel).toContainText('Area 3 of 3');
		await control('Mark whole page').click();
		await expect(panel).toContainText('Area 4 of 4');
		await testInfo.attach('redaction-plan', { body: await page.screenshot(), contentType: 'image/png' });
		const review = await createPreparedCopy(page, 'Removed 4 areas on 3 pages');
		expect(operations).toHaveLength(1);
		expect(JSON.stringify(operations)).not.toMatch(/reviewtoken|public notice/i);
		await expect.poll(() => review.locator('canvas').evaluate((element: HTMLCanvasElement) => {
			return [...element.getContext('2d')!.getImageData(element.width * 0.24, element.height * 0.435, 1, 1).data];
		})).toEqual([0, 0, 0, 255]);
		await testInfo.attach('redaction-review', { body: await page.screenshot(), contentType: 'image/png' });
		await review.getByRole('button', { name: 'Review page 3' }).click();
		await expect(review.locator('.ash-pdf-tool-counter')).toHaveText('3 / 3');
		const copy = await savePreparedCopy(page);
		expect(copy.toString('latin1')).not.toMatch(/REVIEWTOKEN|CONFIDENTIALFILE|SENSITIVEXMP|INTERNALNOTE|INTERNALLINK|\/Font\b|\/Prev\b/);
		await page.getByRole('button', { name: 'Find in PDF' }).click();
		const find = page.getByRole('search', { name: 'Find in PDF' });
		await find.getByRole('textbox').fill('REVIEWTOKEN');
		await expect(find.getByRole('status')).toContainText('No matches');
	});

	test('PDF tools installed release masks the same text across four rotated crops without erasing a nearby rule', async ({ page }, testInfo) => {
		// The blue rule is four points below the baseline on each source page.
		const stream = 'BT /F1 18 Tf 38 230 Td (REMOVE) Tj ET 0 0 1 rg 38 224 76 2 re f';
		await openPdfTools(page, pdf(4, undefined, stream, [], false, '300 400', { rotatedCrops: true }));
		await page.getByRole('tab', { name: 'Redact', exact: true }).click();
		const query = page.getByRole('textbox', { name: 'Find text to mark' });
		await query.fill('REMOVE');
		await query.press('Enter');
		await expect(page.locator('.ash-pdf-tool-redact')).toContainText('Found 4 text matches');
		const review = await createPreparedCopy(page, 'Removed 4 areas on 4 pages');
		for (let n = 0; n < 4; n++) {
			await review.getByRole('button', { name: `Review page ${n + 1}`, exact: true }).click();
			await expect(review.locator('canvas')).toBeVisible();
			const samples = await review.locator('canvas').evaluate((canvas: HTMLCanvasElement, turns) => {
				function read(x: number, y: number) {
					let u = (x - 10) / 280;
					let v = (380 - y) / 360;
					for (let i = 0; i < turns; i++) { [u, v] = [1 - v, u]; }
					return [...canvas.getContext('2d')!.getImageData(Math.floor(u * canvas.width), Math.floor(v * canvas.height), 1, 1).data];
				}
				return [read(42, 231), read(76, 238), read(109, 242), read(70, 225), read(75, 260)];
			}, n);
			const black = [0, 0, 0, 255];
			expect(samples, `Page rotated ${n * 90} degrees`).toEqual([black, black, black, [0, 0, 255, 255], [255, 255, 255, 255]]);
			if (n === 1) { await testInfo.attach('redact-rotated', { body: await page.screenshot(), contentType: 'image/png' }); }
		}
		const saved = await savePreparedCopy(page);
		expect(saved.toString('latin1')).not.toMatch(/REMOVE|\/Font\b|\/Rotate\b/);
		const sizes = await page.evaluate(() => window.aspdfTest.pageSizes());
		expect(sizes).toEqual([[280, 360], [360, 280], [280, 360], [360, 280]]);
	});

	test('PDF tools installed release prepares selective cleanup while preserving the visible text', async ({ page }, testInfo) => {
		await openPdfTools(page, sharingPdf());
		await page.getByRole('tab', { name: 'Clean up' }).click();
		const panel = page.locator('.ash-pdf-tool-sanitize');
		await expect(panel.getByRole('button', { name: 'Create copy' })).toBeEnabled({ timeout: 30000 });
		await expect(panel.getByRole('checkbox', { name: 'Embedded files' })).toBeChecked();
		await panel.getByRole('checkbox', { name: 'Links', exact: true }).check();
		await expect(panel.getByRole('checkbox', { name: 'All annotations' })).not.toBeChecked();
		await testInfo.attach('cleanup-plan', { body: await page.screenshot(), contentType: 'image/png' });
		const review = await createPreparedCopy(page, 'Structures before and after cleanup');
		await expect(review.locator('.ash-pdf-cleanup-row').filter({ hasText: 'All annotations' })).toContainText('2 → 1');
		const saved = (await savePreparedCopy(page)).toString('latin1');
		expect(saved).not.toMatch(/CONFIDENTIALFILE|SENSITIVEXMP|INTERNALLINK|\/OpenAction/);
		expect(saved).toContain('INTERNALNOTE');
		await expect(page.locator('.ash-sessions-pdf-text-content:not([inert])').filter({ hasText: 'REVIEWTOKEN' }).first()).toBeAttached();
	});
});

test('PDF tools follow the visible reader page across prefetch and reopening without moving redactions', async ({ page }) => {
	await openPdfTools(page, pdf(105));
	const source = page.getByRole('textbox', { name: 'Source page', exact: true });
	const reader = page.getByRole('textbox', { name: 'Page number', exact: true });
	const marks = page.locator('.ash-pdf-tool-redact .ash-pdf-tool-regions > span');
	await expect(page.locator('.ash-pdf-tool-organize').getByRole('option', { selected: true })).toContainText('Page 1 ·');
	await page.getByRole('tab', { name: 'Redact', exact: true }).click();
	await expect(source).toHaveValue('1');
	await page.getByRole('button', { name: 'Mark whole page' }).click();
	await expect(marks).toHaveCount(1);
	await page.getByRole('button', { name: 'Close PDF tools' }).click();
	await reader.fill('37');
	await reader.press('Enter');
	await expect(page.locator('.ash-sessions-pdf-status')).toHaveText('Page 37 of 105');
	await page.getByRole('button', { name: 'PDF tools', exact: true }).click();
	await expect(source).toHaveValue('37');
	await expect(marks).toHaveCount(0);
	await page.getByRole('button', { name: 'Previous area' }).click();
	await expect(source).toHaveValue('1');
	await expect(marks).toHaveCount(1);
	await page.getByRole('tab', { name: 'Crop', exact: true }).click();
	await expect(source).toHaveValue('37');
	await page.getByRole('tab', { name: 'Searchable PDF' }).click();
	await expect(page.getByRole('textbox', { name: 'Pages to recognize' })).toHaveValue('37');
});

test('PDF preparation stays hidden on legacy servers and remains accessible in a narrow reader', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 420, height: 820 });
	for (const legacy of [true, false]) {
		await page.goto('/pdfPreview.html?regions=2&tools' + (legacy ? '&legacyTools' : '&noSearch'));
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(() => window.aspdfTest.open());
		await page.getByRole('button', { name: 'PDF tools', exact: true }).click();
		const header = page.locator('.ash-pdf-tools-header');
		await expect(header).toBeVisible();
		await expect(header.getByRole('tab', { name: 'Organize pages' })).toBeInViewport();
		await expect(header.getByRole('button', { name: 'Close PDF tools' })).toBeInViewport();
		if (legacy) {
			await expect(header.locator('[id$="-redact-tab"]')).toHaveCount(0);
			continue;
		}
		await header.getByRole('button', { name: 'More Tabs' }).click();
		await page.getByRole('menuitem', { name: 'Redact', exact: true }).click();
		const panel = page.locator('.ash-pdf-tool-redact');
		await expect(header.getByRole('tab', { name: 'Redact', exact: true })).toBeInViewport();
		await expect(panel.getByRole('textbox', { name: 'Find text to mark' })).toHaveCount(0);
		await page.evaluate(() => window.aspdfTest.colorTheme('hcDark'));
		await panel.locator('summary').press('Enter');
		const width = panel.getByRole('textbox', { name: 'Width (%)' });
		await width.fill('100');
		await expect(panel.getByText(/area must fit inside the page/)).toBeVisible();
		await expect(panel.getByRole('button', { name: 'Mark area', exact: true })).toBeDisabled();
		await width.fill('55');
		await expect(panel.getByText(/area must fit inside the page/)).toBeHidden();
		await panel.getByRole('button', { name: 'Mark area', exact: true }).press('Enter');
		await expect(panel.getByRole('button', { name: 'Create copy' })).toBeEnabled();
		await expect(panel.getByRole('button', { name: 'Create copy' })).toBeInViewport();
		await expect(panel.locator('.selected-area')).toBeVisible();
		const view = (await panel.locator('.ash-pdf-tool-preview').boundingBox())!;
		const sheet = (await panel.locator('.ash-pdf-tool-sheet').boundingBox())!;
		expect(Math.abs((view.x + view.width / 2) - (sheet.x + sheet.width / 2))).toBeLessThan(1);
		await expect(panel.getByRole('button', { name: 'Zoom to 2×' })).toBeInViewport();
		await testInfo.attach('redact-narrow', { body: await page.screenshot(), contentType: 'image/png' });
		await panel.getByRole('button', { name: 'Zoom to 2×' }).click();
		await expect.poll(() => panel.locator('.ash-pdf-tool-preview').evaluate(view => view.scrollHeight > view.clientHeight)).toBeTruthy();
		await panel.getByRole('button', { name: 'Fit page' }).click();
		expect(await page.locator('.ash-pdf-tools').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
	}
});

test('PDF preparation rejects an incomplete search as a unit and never sends a search term to the package', async ({ page }) => {
	const source = pdf(35);
	let bad = true;
	let requests = 0;
	const submitted: unknown[] = [];
	await page.route('**/__aspdf_rpc', async route => {
		const request = route.request().postDataJSON();
		if (request.method === 'pdf/search') {
			requests++;
			const reply = await fixtureRequest(request);
			if (bad && requests > 1) {
				const result = reply.result as { truncatedPages: number[]; };
				result.truncatedPages = [35];
			}
			return route.fulfill({ json: { ...reply, id: request.id } });
		}
		if (request.method === 'pdf/process') {
			submitted.push(request.params.operation);
			return route.fulfill({ json: { id: request.id, result: { kind: 'unavailable' } } });
		}
		return route.fallback();
	});
	await openPdfTools(page, source);
	await page.getByRole('tab', { name: 'Redact', exact: true }).click();
	const panel = page.locator('.ash-pdf-tool-redact');
	const query = panel.getByRole('textbox', { name: 'Find text to mark' });
	const create = panel.getByRole('button', { name: 'Create copy' });
	await query.fill('native review');
	await query.press('Enter');
	await expect(page.locator('.ash-pdf-tools-status.error')).toContainText('No search marks were added');
	expect(requests).toBeGreaterThan(1);
	await expect(create).toBeDisabled();
	await expect(panel.locator('.ash-pdf-tool-regions > span')).toHaveCount(0);
	bad = false;
	await query.fill('native review');
	await query.press('Enter');
	await expect(panel).toContainText('Found 35 text matches');
	await panel.getByRole('button', { name: 'Undo' }).click();
	await expect(create).toBeDisabled();
	await panel.getByRole('button', { name: 'Redo' }).click();
	await create.click();
	await expect(page.locator('.ash-pdf-tools-status.error')).toContainText('Ash PDF 0.5.0');
	expect(submitted).toHaveLength(1);
	expect(JSON.stringify(submitted)).not.toContain('native review');
	await page.evaluate(() => window.aspdfTest.externalWrite());
	await create.click();
	await expect(page.locator('.ash-pdf-tools-status.error')).toContainText('changed');
	expect(submitted).toHaveLength(1);
});

test('PDF Find locates a rotated match on unmounted page 999, tracks zoom and releases highlights', async ({ page }, testInfo) => {
	const bytes = pdf(1000, undefined, undefined, [], false, '300 400', { markerPage: 999 });
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: bytes, contentType: 'application/pdf' }));
	const queried: number[] = [];
	const painted: number[] = [];
	page.on('request', request => {
		if (!request.url().endsWith('/__aspdf_rpc')) { return; }
		const { method, params } = request.postDataJSON();
		if (method === 'pdf/search') { queried.push(params.search.cursor.page); }
		if (method === 'pdf/page' || method === 'pdf/renderPage') { painted.push(params.page); }
	});
	await page.goto('/pdfPreview.html?regions=2');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	const viewer = page.locator('.ash-sessions-pdf-preview');
	const stage = viewer.locator('.ash-sessions-pdf-stage[data-page-number="999"]');
	await expect(stage).toHaveCount(0);
	await viewer.locator('.ash-sessions-pdf-page:visible').first().focus();
	await page.keyboard.press('Control+f');
	const find = viewer.getByRole('search', { name: 'Find in PDF' });
	const input = find.getByRole('textbox');
	await expect(input).toBeFocused();
	await input.fill('unique marker');
	await expect(find.getByRole('status')).toHaveText('1 of 1');
	await expect(viewer.locator('.ash-sessions-pdf-status')).toHaveText('Page 999 of 1000');
	expect(queried).toHaveLength(32);
	expect(queried[31]).toBe(993);
	expect(painted.some(n => n > 20 && n < 980)).toBe(false);
	const current = stage.locator('.ash-pdf-find-matches .current').first();
	await expect(current).toBeInViewport();
	const position = () => current.evaluate(element => {
		const page = element.closest('.ash-sessions-pdf-stage')!.getBoundingClientRect();
		const rect = element.getBoundingClientRect();
		return [(rect.left - page.left) / page.width, (rect.top - page.top) / page.height, rect.width / page.width, rect.height / page.height];
	});
	const before = await position();
	expect(before[3]).toBeGreaterThan(before[2]);
	await input.press('Control+=');
	await expect.poll(async () => (await position()).every((v, i) => Math.abs(v - before[i]) < 0.002)).toBe(true);
	for (const scheme of ['dark', 'light', 'hcDark', 'hcLight'] as const) {
		await page.evaluate(scheme => window.aspdfTest.colorTheme(scheme), scheme);
		await expect(current).toHaveCSS('pointer-events', 'none');
		await expect.poll(async () => current.evaluate(element => getComputedStyle(element).outlineStyle)).toBe('solid');
		// A white focus outline on white PDF paper can pass a computed-style check.
		const rect = (await current.boundingBox())!;
		const clip = { x: rect.x - 5, y: rect.y - 5, width: rect.width + 10, height: rect.height + 10 };
		const painted = await page.screenshot({ clip });
		const plain = await page.screenshot({ clip, style: '.ash-pdf-find-matches { visibility: hidden !important; }' });
		expect(painted.equals(plain), scheme + ' should visibly mark the hit').toBe(false);
		await testInfo.attach('find-' + scheme, { body: await page.screenshot(), contentType: 'image/png' });
	}
	await scrollQuicklyToPage(page, 1, 1000);
	await expect(stage).toHaveCount(0);
	await input.press('F3');
	await expect(current).toBeInViewport();
	await expect(viewer.locator('.ash-sessions-pdf-status')).toHaveText('Page 999 of 1000');
	expect(queried).toHaveLength(32);
	await input.press('Escape');
	await expect(find).toBeHidden();
	await expect(viewer.locator('.ash-pdf-find-matches')).toHaveCount(0);
	expect(await page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
	expect(await page.evaluate(() => window.aspdfTest.errors())).toEqual([]);
});

test('PDF Find handles whole words, case, invalid patterns, wrapping, localized controls and a narrow pane', async ({ page }) => {
	await page.goto('/pdfPreview.html?locale=zh-CN&scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	const messages: Record<string, string> = JSON.parse(readFileSync('extensions/pdf-preview/browser/l10n/zh-CN/reader.json', 'utf8')).ash;
	const label = (key: string, ...values: number[]) => messages['sessions.pdfPreview.' + key]!.replace(/\{(\d+)\}/g, (_, i) => String(values[Number(i)]));
	await page.getByRole('button', { name: label('find'), exact: true }).click();
	const box = page.getByRole('search');
	const input = box.getByRole('textbox');
	const results = box.getByRole('status');
	await input.fill('NATIVE');
	await expect(results).toHaveText(label('findCount', 1, 2));
	await input.press('Enter');
	await expect(page.locator('.ash-sessions-pdf-status')).toHaveText(label('page', 2, 2));
	await input.press('F3');
	await expect(page.locator('.ash-sessions-pdf-status')).toHaveText(label('page', 1, 2));
	await input.press('Shift+Enter');
	await expect(page.locator('.ash-sessions-pdf-status')).toHaveText(label('page', 2, 2));
	await box.getByRole('button', { name: label('matchCase') }).click();
	await expect(results).toHaveText(label('findNone'));
	await input.fill('nat');
	await expect(results).toHaveText(label('findCount', 2, 2));
	await box.getByRole('button', { name: label('wholeWord') }).click();
	await expect(results).toHaveText(label('findNone'));
	await box.getByRole('button', { name: label('regex') }).click();
	await input.fill('[');
	await expect(input).toHaveAttribute('aria-invalid', 'true');
	await input.fill('nat.ve');
	await expect(results).toHaveText(label('findCount', 2, 2));
	await expect(input).toHaveAttribute('aria-invalid', 'false');
	await page.evaluate(() => window.aspdfTest.resize(320, 560));
	expect(await box.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
	await box.getByRole('button', { name: label('findClose') }).click();
	await expect(box).toBeHidden();
	await expect(page.locator('.ash-sessions-pdf-page:visible')).toBeFocused();
});

test('PDF Find starts on a later reading page, wraps once and counts in document order', async ({ page }) => {
	const bytes = pdf(41, undefined, 'BT /F1 12 Tf 10 100 Td (item item item item) Tj ET');
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: bytes, contentType: 'application/pdf' }));
	const queried: number[] = [];
	page.on('request', request => {
		if (!request.url().endsWith('/__aspdf_rpc')) { return; }
		const { method, params } = request.postDataJSON();
		if (method === 'pdf/search') { queried.push(params.search.cursor.page); }
	});
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.cite('page=38'));
	const pageNumber = page.locator('.ash-sessions-pdf-status');
	await expect(pageNumber).toHaveText('Page 38 of 41');
	await page.getByRole('button', { name: 'Find in PDF' }).click();
	const find = page.getByRole('search');
	const query = find.getByRole('textbox');
	await query.fill('item');
	await expect(find.getByRole('status')).toHaveText('149 of 164');
	expect(queried).toEqual([38, 1, 33]);
	await expect(pageNumber).toHaveText('Page 38 of 41');
	await query.press('Shift+Enter');
	await expect(find.getByRole('status')).toHaveText('148 of 164');
	await expect(pageNumber).toHaveText('Page 37 of 41');
	await query.press('Enter');
	await expect(pageNumber).toHaveText('Page 38 of 41');
});

test('PDF Find navigates multiple hits on the current page without requesting another raster', async ({ page }) => {
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	const renders: number[] = [];
	page.on('request', request => {
		if (!request.url().endsWith('/__aspdf_rpc')) { return; }
		const { method, params } = request.postDataJSON();
		if ((method === 'pdf/page' || method === 'pdf/renderPage') && !params.rasterOnly) { renders.push(params.page); }
	});
	await page.getByRole('button', { name: 'Find in PDF' }).click();
	const find = page.getByRole('search');
	const query = find.getByRole('textbox');
	await query.fill('e');
	await expect(find.getByRole('status')).toHaveText('1 of 6');
	const current = page.locator('.ash-pdf-find-matches .current');
	const start = await current.evaluate(element => element.getBoundingClientRect().left);
	await query.press('Enter');
	await expect(find.getByRole('status')).toHaveText('2 of 6');
	await expect.poll(() => current.evaluate(element => element.getBoundingClientRect().left)).toBeGreaterThan(start);
	await query.press('Shift+F3');
	await expect(find.getByRole('status')).toHaveText('1 of 6');
	expect(renders).toEqual([]);
});

test('PDF Find cancels the in-flight operation and ignores its late reply', async ({ page }) => {
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	let operation = '';
	let cancelled = '';
	await page.route('**/__aspdf_rpc', async route => {
		const request = route.request().postDataJSON();
		if (request.method === 'pdf/search' && request.params.search.query === 'review') {
			operation = request.params.operationId;
			await gate;
		}
		if (request.method === 'pdf/cancelRender') { cancelled = request.params.operationId; }
		await route.fallback();
	});
	await page.getByRole('button', { name: 'Find in PDF' }).click();
	const input = page.getByRole('search').getByRole('textbox');
	await input.fill('review');
	try {
		await expect.poll(() => operation).not.toBe('');
		await input.fill('no occurrence');
		await expect.poll(() => cancelled).toBe(operation);
	} finally { release(); }
	await expect(page.getByRole('search').getByRole('status')).toHaveText('No matches');
	await expect(page.locator('.ash-pdf-find-matches')).toHaveCount(0);
	expect(await page.evaluate(() => window.aspdfTest.errors())).toEqual([]);
});

test('PDF Find cancelled during a scroll leaves the reader on the chosen page', async ({ page }) => {
	const bytes = pdf(40, undefined, undefined, [], false, '300 400', { markerPage: 39 });
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: bytes, contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?scrollMode=continuous');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	let waiting = false;
	await page.route('**/__aspdf_rpc', async route => {
		const { method, params } = route.request().postDataJSON();
		if (method === 'pdf/search' && params.search.cursor.page === 33) {
			waiting = true;
			await gate;
		}
		await route.fallback();
	});
	await page.getByRole('button', { name: 'Find in PDF' }).click();
	const query = page.getByRole('search').getByRole('textbox');
	try {
		await query.fill('unique marker');
		await expect.poll(() => waiting).toBe(true);
		await scrollQuicklyToPage(page, 10, 40);
		await query.press('Escape');
	} finally { release(); }
	const chosen = page.locator('[data-page-number="10"] .ash-sessions-pdf-text-content');
	await expect(chosen).toHaveText('aspdf native review');
	await expect(chosen).toBeInViewport();
	await expect(page.locator('.ash-pdf-find-matches')).toHaveCount(0);
	await expect(page.getByRole('search')).toBeHidden();
	expect(await page.evaluate(() => window.aspdfTest.errors())).toEqual([]);
});

test('PDF Find flags a scanned body even if its native header matches', async ({ page }) => {
	const scan = 'q 300 0 0 350 0 0 cm BI /W 2 /H 2 /BPC 8 /CS /G /F /AHx ID FFF0F0FF> EI Q\nBT /F1 18 Tf 30 365 Td (Report) Tj ET';
	const body = pdf(2, undefined, scan, [], false, '300 400', { markerPage: 2 });
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body, contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	await page.getByRole('button', { name: 'Find in PDF' }).click();
	const find = page.getByRole('search');
	await find.getByRole('textbox').fill('Report');
	await expect(find.getByRole('status')).toHaveText('1 of 1 · page 1 may need OCR');
	await find.getByRole('textbox').fill('missing');
	await expect(find.getByRole('status')).toHaveText('No matches · page 1 may need OCR');
	await expect(page.locator('.ash-pdf-find-matches')).toHaveCount(0);
});

test('PDF Find explains empty scans and degrades on a connection without native search', async ({ page }) => {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(2, undefined, ''), contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	await page.getByRole('button', { name: 'Find in PDF' }).click();
	await page.getByRole('search').getByRole('textbox').fill('test');
	await expect(page.getByRole('search').getByRole('status')).toContainText('2 pages may need OCR');
	await page.evaluate(() => window.aspdfTest.dispose());
	await page.goto('/pdfPreview.html?noSearch');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	await expect(page.getByRole('button', { name: 'Find in PDF' })).toBeDisabled();
	await expect(page.getByRole('button', { name: 'Next page', exact: true })).toBeEnabled();
});

test('PDF citations verify the saved digest, storage revision and dirty working copy before revealing', async ({ page }) => {
	const sha = createHash('sha256').update(pdf()).digest('hex');
	await page.goto('/pdfPreview.html?regions=2');
	await page.waitForFunction(() => !!window.aspdfTest);
	const cite = (fragment: string) => page.evaluate(value => window.aspdfTest.cite(value), fragment);
	const status = page.locator('.ash-sessions-pdf-status');
	const mark = page.locator('.ash-sessions-pdf-stage[data-page-number="2"] .ash-pdf-find-matches .current');
	await cite('page=2&sha256=' + sha + '&rect=100000,400000,200000,500000;220000,400000,270000,500000');
	await expect(status).toHaveText('Page 2 of 2');
	await expect(mark).toHaveCount(2);
	await expect(mark.first()).toBeInViewport();
	expect(await mark.first().evaluate(el => (el as HTMLElement).style.width)).toBe('10%');
	await cite('page=1&sha256=' + '0'.repeat(64));
	await expect.poll(() => page.evaluate(() => window.aspdfTest.warnings().join(' '))).toContain('different PDF version');
	await expect(status).toHaveText('Page 2 of 2');
	await expect(mark).toHaveCount(0);
	await cite('page=1');
	await expect(status).toHaveText('Page 1 of 2');
	await page.evaluate(() => window.aspdfTest.externalWrite());
	await cite('page=2&sha256=' + sha);
	await expect.poll(() => page.evaluate(() => window.aspdfTest.warnings().join(' '))).toContain('PDF file changed');
	await expect(status).toHaveText('Page 1 of 2');
	await page.getByRole('button', { name: 'Add note', exact: true }).click();
	await expect.poll(() => page.evaluate(() => window.aspdfTest.dirty())).toBe(true);
	await cite('page=2&sha256=' + sha);
	await expect.poll(() => page.evaluate(() => window.aspdfTest.warnings().join(' '))).toContain('Save or discard');
	await expect(status).toHaveText('Page 1 of 2');
	await expect(page.locator('.ash-sessions-pdf-preview')).toHaveCount(1);
});

test('PDF Find and incoming citations preserve a pending annotation', async ({ page }) => {
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	const viewer = page.locator('.ash-sessions-pdf-preview');
	const find = viewer.getByRole('button', { name: 'Find in PDF', exact: true });
	await find.click();
	await viewer.getByRole('search').getByRole('textbox').fill('review');
	await viewer.getByRole('button', { name: 'Add text box', exact: true }).click();
	await expect(viewer.getByRole('search')).toBeHidden();
	await viewer.locator('.ash-sessions-pdf-stage').click();
	const draft = viewer.getByRole('textbox', { name: 'Text box', exact: true });
	await draft.fill('Uncommitted edit');
	await expect(find).toBeDisabled();
	await page.evaluate(() => window.aspdfTest.cite('page=2'));
	await expect.poll(() => page.evaluate(() => window.aspdfTest.warnings().join(' '))).toContain('current annotation');
	await expect(draft).toHaveValue('Uncommitted edit');
	await expect(viewer.locator('.ash-sessions-pdf-status')).toHaveText('Page 1 of 2');
	await draft.press('Escape');
	await expect(find).toBeEnabled();
	await find.click();
	await expect(viewer.getByRole('search').getByRole('status')).toHaveText('1 of 2');
});

test('PDF signed files keep navigation and search while withholding editing actions', async ({ page }) => {
	const bytes = pdf(2, undefined, undefined, [], false, '300 400', { signed: true });
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: bytes, contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	for (const name of ['Add note', 'Highlight selection', 'Draw', 'Add text box', 'Erase highlights and drawings']) {
		await expect(page.getByRole('button', { name, exact: true })).toBeDisabled();
	}
	await page.getByRole('button', { name: 'PDF comments', exact: true }).click();
	await expect(page.getByText('Annotations are unavailable because this PDF has a digital signature.')).toBeVisible();
	await expect(page.getByRole('textbox', { name: 'Annotation text' })).toBeDisabled();
	await expect(page.getByRole('button', { name: 'Find in PDF' })).toBeEnabled();
	await expect(page.getByRole('button', { name: 'Next page', exact: true })).toBeEnabled();
});

test('The built-in PDF preview can be withdrawn without losing a pending annotation', async ({ page }) => {
	await page.goto('/pdfPreview.html?locale=en');
	await page.waitForFunction(() => !!window.aspdfTest);
	const resource = await page.evaluate(() => window.aspdfTest.openToolResponse());
	const viewer = page.getByRole('region', { name: 'PDF — tool-report.pdf' });
	await viewer.getByRole('button', { name: 'PDF comments', exact: true }).click();
	await viewer.getByRole('textbox', { name: 'Annotation text' }).fill('Keep this draft');
	await viewer.getByRole('button', { name: 'Add note', exact: true }).click();
	const hasDraft = () => page.evaluate(resource => window.aspdfTest.hasBackup(resource, 'Keep this draft'), resource);
	await expect.poll(hasDraft).toBe(true);
	expect(await page.evaluate(() => window.aspdfTest.setPreviewEnabled(false))).not.toContain('sessions.editor.pdfPreview');
	await page.evaluate(() => window.aspdfTest.closeFirst());
	await page.evaluate(() => window.aspdfTest.restoreWorkspace());
	await expect(viewer).toHaveCount(0);
	expect(await hasDraft()).toBe(true);
	expect(await page.evaluate(resource => window.aspdfTest.hasDraft(resource), resource)).toBe(true);
	expect(await page.evaluate(() => window.aspdfTest.setPreviewEnabled(true))).toContain('sessions.editor.pdfPreview');
	await expect(viewer).toBeVisible();
	await expect(viewer.locator('.ash-sessions-pdf-annotation textarea')).toHaveValue('Keep this draft');
	await page.evaluate(async resource => {
		await window.aspdfTest.setPreviewEnabled(false);
		window.aspdfTest.closeFirst();
		await window.aspdfTest.discardDraft(resource);
	}, resource);
	expect(await hasDraft()).toBe(false);
	expect(await page.evaluate(() => window.aspdfTest.errors())).toEqual([]);
});

test('Discarding a PDF whose source has disappeared closes the native document without rendering or recovery', async ({ page }) => {
	await page.goto('/pdfPreview.html?locale=en');
	await page.waitForFunction(() => !!window.aspdfTest);
	const resource = await page.evaluate(() => window.aspdfTest.openToolResponse());
	const viewer = page.getByRole('region', { name: 'PDF — tool-report.pdf' });
	await viewer.getByRole('button', { name: 'PDF comments', exact: true }).click();
	await viewer.getByRole('textbox', { name: 'Annotation text' }).fill('Temporary note');
	await viewer.getByRole('button', { name: 'Add note', exact: true }).click();
	const hasBackup = () => page.evaluate(resource => window.aspdfTest.hasBackup(resource, 'Temporary note'), resource);
	await expect.poll(hasBackup).toBe(true);
	await page.evaluate(() => window.aspdfTest.retireToolResponse());
	const methods: string[] = [];
	page.on('request', request => {
		if (request.url().endsWith('/__aspdf_rpc')) methods.push(request.postDataJSON().method);
	});
	await page.evaluate(() => window.aspdfTest.closeFirst(true));
	await expect.poll(() => methods).toContain('pdf/close');
	await expect.poll(hasBackup).toBe(false);
	await page.evaluate(() => window.aspdfTest.restoreWorkspace());
	expect(methods.filter(method => method !== 'pdf/cancelRender')).toEqual(['pdf/close']);
	expect(await page.evaluate(() => window.aspdfTest.errors())).toEqual([]);
});

test('A tool PDF restores unsaved annotations after its renderer crashes', async ({ page, context }) => {
	await page.goto('/pdfPreview.html?locale=zh-CN');
	await page.waitForFunction(() => !!window.aspdfTest);
	const resource = await page.evaluate(() => window.aspdfTest.openToolResponse());
	const viewer = page.getByRole('region', { name: 'PDF — tool-report.pdf' });
	const noteInput = viewer.getByRole('textbox', { name: '批注内容' });
	const addNote = viewer.getByRole('button', { name: '添加便签', exact: true });
	await viewer.getByRole('button', { name: 'PDF 评论', exact: true }).click();
	await noteInput.fill('放弃的批注');
	await addNote.click();
	await expect(viewer.locator('.ash-sessions-pdf-annotation textarea')).toHaveValue('放弃的批注');
	const hasBackup = (contents?: string) => page.evaluate(({ resource, contents }) => window.aspdfTest.hasBackup(resource, contents), { resource, contents });
	await expect.poll(() => hasBackup('放弃的批注')).toBe(true);
	await page.evaluate(() => { window.aspdfTest.retireToolResponse(); return window.aspdfTest.revert(); });
	await expect(viewer.locator('.ash-sessions-pdf-annotation')).toHaveCount(0);
	await expect.poll(() => hasBackup()).toBe(false);
	await noteInput.fill('崩溃前的批注');
	await addNote.click();
	await expect(viewer.getByRole('button', { name: '保存副本', exact: true })).toBeEnabled();
	await expect.poll(() => hasBackup('崩溃前的批注')).toBe(true);
	const debuggerSession = await context.newCDPSession(page);
	const crashed = page.waitForEvent('crash');
	void debuggerSession.send('Page.crash').catch(() => undefined);
	await crashed;

	const reopened = await context.newPage();
	try {
		await routePdfFixture(reopened);
		await reopened.goto('/pdfPreview.html?locale=zh-CN');
		await reopened.waitForFunction(() => !!window.aspdfTest);
		await reopened.evaluate(() => window.aspdfTest.restoreWorkspace());
		const restored = reopened.getByRole('region', { name: 'PDF — tool-report.pdf' });
		await expect(restored.locator('.ash-sessions-pdf-text')).toContainText('aspdf native review');
		await expect(restored.locator('.ash-sessions-pdf-annotation textarea')).toHaveValue('崩溃前的批注');
		expect(await reopened.evaluate(() => window.aspdfTest.errors())).toEqual([]);
		await restored.getByRole('button', { name: '保存副本', exact: true }).click();
		await expect.poll(() => reopened.evaluate(resource => window.aspdfTest.hasBackup(resource), resource)).toBe(false);
		await reopened.evaluate(() => window.aspdfTest.open(false, 'review-copy.pdf'));
		await expect(reopened.locator('.ash-sessions-pdf-annotation textarea')).toHaveValue('崩溃前的批注');
	} finally {
		await reopened.evaluate(() => window.aspdfTest?.dispose()).catch(() => undefined);
		await reopened.close();
	}
});

test('PDF keeps the original error when navigation creation fails', async ({ page }) => {
	await page.goto('/pdfPreview.html');
	await page.waitForFunction(() => !!window.aspdfTest);
	const failure = await page.evaluate(async () => {
		const append = Element.prototype.append;
		Element.prototype.append = function (this: Element, ...nodes: (Node | string)[]) {
			if (this.classList.contains('ash-sessions-pdf-navigation-pane')) { throw new Error('PDF navigation creation failed'); }
			append.apply(this, nodes);
		};
		try {
			await window.aspdfTest.createWithPaneHost();
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		} finally {
			Element.prototype.append = append;
		}
	});
	expect(failure).toBe('PDF navigation creation failed');
	await expect(page.locator('.ash-editor-pane-host')).toHaveCount(0);
	await page.evaluate(() => window.aspdfTest.open(true));
	await expect(page.getByRole('region', { name: 'PDF — review.pdf' }).getByRole('status')).toHaveText('Page 1 of 2');
});

test('PDF thumbnails open beside the document and follow page navigation', async ({ page }) => {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(24, 2), contentType: 'application/pdf' }));
	const thumbnailRequests: number[] = [];
	await page.route('**/__aspdf_rpc', route => {
		const request = route.request().postDataJSON();
		if (['pdf/page', 'pdf/renderPage'].includes(request.method) && request.params.dimension === 256) {
			thumbnailRequests.push(request.params.page);
		}
		return route.fallback();
	});
	await page.goto('/pdfPreview.html?locale=zh-CN');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const viewer = page.locator('.ash-sessions-pdf-preview');
	const toolbar = viewer.locator('.ash-sessions-pdf-controls');
	const toggle = toolbar.getByRole('button', { name: 'PDF 页面导航', exact: true });
	const rail = viewer.locator('.ash-sessions-pdf-navigation-pane');
	const list = rail.getByRole('listbox', { name: '页面缩略图', exact: true });
	const option = (number: number) => list.getByRole('option', { name: `第 ${number} 页`, exact: true });
	const input = viewer.locator('.ash-sessions-pdf-page-number');
	const reader = viewer.locator('.ash-sessions-pdf-continuous');
	await expect(reader).toBeVisible();
	await expect(toolbar.getByRole('button').first()).toHaveAccessibleName('PDF 页面导航');
	await expect(toggle.locator('.ash-icon-list-unordered')).toBeVisible();
	await expect(toggle).toHaveAttribute('aria-expanded', 'false');
	await expect(rail).toBeHidden();
	await expect(rail.getByRole('option', { includeHidden: true })).toHaveCount(0);
	// The continuous reader may prepare its mounted neighbors while the thumbnail sidebar is closed.
	const mounted = await reader.locator('[data-page-number]').evaluateAll(rows => rows.map(row => Number((row as HTMLElement).dataset.pageNumber)));
	expect(thumbnailRequests.every(number => mounted.includes(number))).toBe(true);

	const comments = toolbar.getByRole('button', { name: 'PDF 评论', exact: true });
	const annotations = viewer.getByRole('complementary', { name: 'PDF 批注', exact: true, includeHidden: true });
	await expect(viewer.getByRole('status')).toHaveText('第 1 页，共 24 页');
	await expect(comments).toHaveAttribute('aria-expanded', 'false');
	await expect(annotations).toBeHidden();
	const collapsedBackground = await toggle.evaluate(button => getComputedStyle(button).backgroundColor);
	await expect(comments).toHaveCSS('background-color', collapsedBackground);
	await comments.press('Enter');
	await expect(annotations).toBeVisible();
	const expandedBackground = await comments.evaluate(button => getComputedStyle(button).backgroundColor);
	expect(expandedBackground).not.toBe(collapsedBackground);
	await toggle.press('Enter');
	await expect(toggle).toHaveAttribute('aria-expanded', 'true');
	await expect(toggle).toHaveCSS('background-color', expandedBackground);
	await expect(list).toBeVisible();
	await expect(option(1)).toHaveAttribute('aria-selected', 'true');
	await expect(option(1).locator('img')).toHaveJSProperty('naturalWidth', 192);
	await expect(option(2).locator('img')).toHaveJSProperty('naturalWidth', 256);
	const portraitHeight = (await option(1).boundingBox())!.height;
	await expect.poll(async () => (await option(2).boundingBox())!.height).toBeLessThan(portraitHeight - 40);
	for (const pageNumber of [1, 2]) {
		const row = option(pageNumber);
		const image = row.locator('> img');
		const [rowBounds, labelBounds, imageMetrics] = await Promise.all([
			row.boundingBox(), row.locator('> .ash-sessions-pdf-thumbnail-number').boundingBox(),
			image.evaluate((element: HTMLImageElement) => {
				const { top, bottom, width, height } = element.getBoundingClientRect();
				const style = getComputedStyle(element);
				const contentWidth = width - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
				const contentHeight = height - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth);
				return {
					top, bottom,
					contentRatio: contentWidth / contentHeight,
					intrinsicRatio: element.naturalWidth / element.naturalHeight,
				};
			}),
		]);
		expect(imageMetrics.top).toBeGreaterThan(rowBounds!.y);
		expect(imageMetrics.bottom).toBeLessThan(labelBounds!.y);
		expect(labelBounds!.y + labelBounds!.height).toBeLessThan(rowBounds!.y + rowBounds!.height);
		expect(imageMetrics.contentRatio).toBeCloseTo(imageMetrics.intrinsicRatio, 2);
	}
	const tabs = rail.getByRole('tablist', { name: 'PDF 页面导航' });
	const thumbnails = tabs.getByRole('tab', { name: '缩略图', exact: true });
	const outline = tabs.getByRole('tab', { name: '目录', exact: true });
	await expect(thumbnails).toHaveAttribute('aria-selected', 'true');
	await thumbnails.press('ArrowRight');
	await expect(outline).toBeFocused();
	await outline.press('Enter');
	const emptyOutline = rail.getByRole('tabpanel', { name: '目录', exact: true });
	await expect(emptyOutline).toBeVisible();
	await expect(emptyOutline).toBeEmpty();
	await outline.press('Tab');
	await expect(emptyOutline).toBeFocused();
	await thumbnails.click();
	await expect(list).toBeVisible();
	await expect(option(3).locator('.ash-sessions-pdf-thumbnail-number')).toHaveText('3');
	expect(await list.getByRole('option').count()).toBeLessThan(24);
	expect(thumbnailRequests.length).toBeLessThan(24);
	const railBounds = (await rail.boundingBox())!;
	const readerBounds = (await reader.boundingBox())!;
	expect(railBounds.x + railBounds.width).toBeCloseTo(readerBounds.x, 0);

	await option(3).click();
	await expect(input).toHaveValue('3');
	await expect(viewer.getByRole('status')).toHaveText('第 3 页，共 24 页');
	await expect(option(3)).toHaveAttribute('aria-selected', 'true');
	const viewport = reader.locator('> .ash-scrollbar-viewport');
	await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
	await viewport.evaluate(element => { element.scrollTop = 0; });
	await expect(input).toHaveValue('1');
	await expect(option(1)).toHaveAttribute('aria-selected', 'true');
	await expect(option(3)).toHaveAttribute('aria-selected', 'false');

	await list.press('End');
	await expect(viewer.getByRole('status')).toHaveText('第 24 页，共 24 页');
	await expect(option(24)).toHaveAttribute('aria-selected', 'true');
	await list.press('Escape');
	await expect(rail).toBeHidden();
	await expect(rail.locator('img')).toHaveCount(0);
	await expect(toggle).toBeFocused();
	await expect(toggle).toHaveCSS('background-color', collapsedBackground);

	await page.evaluate(() => window.aspdfTest.setScrollMode('paged'));
	await expect(reader).toHaveCount(0);
	await expect(viewer).toHaveAttribute('aria-busy', 'false');
	await toggle.click();
	await expect(option(24)).toHaveAttribute('aria-selected', 'true');
	await list.press('Home');
	await expect(viewer.getByRole('status')).toHaveText('第 1 页，共 24 页');
	await expect(option(1)).toHaveAttribute('aria-selected', 'true');

	const readingArea = viewer.locator('.ash-sessions-pdf-reading-area');
	await page.evaluate(() => window.aspdfTest.resize(560, 480));
	const [left, center, right] = await Promise.all([rail.boundingBox(), readingArea.boundingBox(), annotations.boundingBox()]);
	expect(left!.x + left!.width).toBeCloseTo(center!.x, 0);
	expect(center!.x + center!.width).toBeCloseTo(right!.x, 0);
	expect(right!.y).toBeCloseTo(center!.y, 0);
	expect(right!.height).toBeCloseTo(center!.height, 0);

	const note = annotations.getByRole('textbox', { name: '批注内容', exact: true });
	await note.fill('未保存的批注');
	await note.press('Escape');
	await expect(comments).toBeFocused();
	await expect(annotations).toBeHidden();
	await expect(toggle).toHaveAttribute('aria-expanded', 'true');
	await expect(list).toBeVisible();
	await expect.poll(async () => (await readingArea.boundingBox())!.width).toBeGreaterThan(center!.width);
	await comments.press('Enter');
	await expect(note).toHaveValue('未保存的批注');
});

test('PDF sidebar dividers resize independently and restore their default widths', async ({ page }) => {
	await page.goto('/pdfPreview.html?locale=zh-CN');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(async () => {
		window.aspdfTest.resize(900, 620);
		await window.aspdfTest.open(true);
	});
	const viewer = page.locator('.ash-sessions-pdf-preview');
	const left = viewer.getByRole('complementary', { name: 'PDF 页面导航', exact: true });
	const right = viewer.getByRole('complementary', { name: 'PDF 批注', exact: true });
	const reader = viewer.locator('.ash-sessions-pdf-reading-area');
	const navigation = viewer.getByRole('button', { name: 'PDF 页面导航', exact: true });
	const comments = viewer.getByRole('button', { name: 'PDF 评论', exact: true });
	const leftDivider = viewer.getByRole('separator', { name: '调整 PDF 页面导航宽度', exact: true });
	const rightDivider = viewer.getByRole('separator', { name: '调整 PDF 正文和批注宽度', exact: true });
	await navigation.click();
	await comments.click();
	await expect(left).toHaveAttribute('data-part', 'auxiliarybar-left');
	await expect(right).toHaveAttribute('data-part', 'auxiliarybar-right');
	await expect(left).toHaveCSS('width', '160px');
	await expect(right).toHaveCSS('width', '220px');
	await page.evaluate(() => window.aspdfTest.resize(560, 520));
	const widthBefore = (await reader.boundingBox())!.width;
	const leftBounds = (await leftDivider.boundingBox())!;
	const x = leftBounds.x + leftBounds.width / 2;
	const y = leftBounds.y + leftBounds.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x - 40, y, { steps: 4 });
	await page.mouse.up();
	await expect(left).toHaveCSS('width', '120px');
	await expect(right).toHaveCSS('width', '220px');
	await rightDivider.press('ArrowRight');
	await expect(right).toHaveCSS('width', '210px');
	await expect(left).toHaveCSS('width', '120px');
	await expect.poll(async () => (await reader.boundingBox())!.width).toBe(widthBefore + 50);

	await page.evaluate(() => window.aspdfTest.resize(310, 520));
	await expect.poll(async () => (await reader.boundingBox())!.width).toBeGreaterThanOrEqual(155);
	await page.evaluate(() => window.aspdfTest.resize(560, 520));
	await expect(left).toHaveCSS('width', '120px');
	await expect(right).toHaveCSS('width', '210px');

	await comments.click();
	await expect(right).toBeHidden();
	await expect(rightDivider).toHaveAttribute('aria-disabled', 'true');
	await comments.click();
	await expect(right).toHaveCSS('width', '210px');
	await page.evaluate(() => window.aspdfTest.resize(900, 620));
	await leftDivider.dblclick();
	await rightDivider.dblclick();
	await expect(left).toHaveCSS('width', '160px');
	await expect(right).toHaveCSS('width', '220px');
});

for (const mode of ['continuous', 'paged']) {
	test(`PDF shows the latest thumbnail while the native raster is pending in ${mode} mode`, async ({ page }) => {
		await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(16, 9), contentType: 'application/pdf' }));
		await page.goto(`/pdfPreview.html?scrollMode=${mode}`);
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(() => window.aspdfTest.open(true));
		const viewer = page.locator('.ash-sessions-pdf-preview');
		const status = viewer.getByRole('status');
		const rail = viewer.locator('.ash-sessions-pdf-thumbnails');
		await viewer.getByRole('button', { name: 'PDF page navigation', exact: true }).click();
		await rail.locator('> .ash-scrollbar-viewport').evaluate(element => { element.scrollTop = 7 * 184; });
		const option = (number: number) => rail.getByRole('option', { name: `Page ${number}`, exact: true });
		await expect(option(8).locator('img')).toHaveJSProperty('naturalHeight', 256);
		await expect(option(9).locator('img')).toHaveJSProperty('naturalWidth', 256);
		const readingArea = viewer.locator('.ash-sessions-pdf-reading-area');
		const preview = readingArea.locator('.ash-sessions-pdf-page-thumbnail:visible');
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		let firstRasterPending = false;
		await page.route('**/__aspdf_rpc', async route => {
			const { method, params } = route.request().postDataJSON();
			if (['pdf/page', 'pdf/renderPage'].includes(method) && params.page >= 8 && params.dimension === 1600) {
				if (params.page === 8) { firstRasterPending = true; }
				await gate;
			}
			await route.fallback();
		});
		try {
			await option(8).click();
			await expect(preview).toHaveJSProperty('width', 192);
			await expect.poll(() => firstRasterPending).toBe(true);
			await option(9).click();
			await expect(preview).toHaveJSProperty('width', 256);
			await expect(preview).toBeInViewport();
			const bounds = (await preview.boundingBox())!;
			expect(bounds.width / bounds.height).toBeCloseTo(2, 2);
			await expect(status).toHaveText('Page 1 of 16');
			await expect(viewer).toHaveAttribute('aria-busy', 'true');
			// Removing the sidebar releases its object URLs while the main preview is still needed.
			await viewer.getByRole('button', { name: 'PDF page navigation', exact: true }).click();
			await expect(preview).toBeInViewport();
		} finally { release(); }
		await expect(status).toHaveText('Page 9 of 16');
		const full = readingArea.locator('[data-page-number="9"] .ash-sessions-pdf-rasters > img').first();
		await expect(full).toHaveJSProperty('naturalWidth', 1600);
		await expect(full).toBeInViewport();
		await expect(preview).toHaveCount(0);
		await expect(viewer).toHaveAttribute('aria-busy', 'false');
		expect(await page.evaluate(() => window.aspdfTest.errors())).toEqual([]);
	});
}

test('PDF navigation reports outline and thumbnail failures without disabling page links', async ({ page }) => {
	await page.route('**/__aspdf_rpc', route => {
		const request = route.request().postDataJSON();
		if (request.method === 'pdf/outline' || request.params.dimension === 256) {
			return route.fulfill({ json: { id: request.id, error: { code: -32170, message: 'PdfNotFound', data: { kind: 'PdfNotFound' } } } });
		}
		return route.fallback();
	});
	await page.goto('/pdfPreview.html?locale=zh-CN&scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	const viewer = page.locator('.ash-sessions-pdf-preview');
	await viewer.getByRole('button', { name: 'PDF 页面导航', exact: true }).click();
	const errors = () => page.evaluate(() => window.aspdfTest.errors().sort());
	const expected = ['无法加载 PDF 目录：PdfNotFound', '无法加载 PDF 缩略图：PdfNotFound'].sort();
	await expect.poll(errors).toEqual(expected);
	await viewer.getByRole('option', { name: '第 2 页', exact: true }).click();
	await expect(viewer).toHaveAttribute('aria-busy', 'false');
	await expect(viewer.locator('.ash-sessions-pdf-page-number')).toHaveValue('2');
	expect(await errors()).toEqual(expected);
});

test('PDF thumbnail navigation retains the selected page when the view reaches the scroll limit', async ({ page }) => {
	await page.goto('/pdfPreview.html');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(async () => {
		// With navigation open, two fitted pages need to overflow without filling the viewport with page two.
		window.aspdfTest.resize(620, 1040);
		await window.aspdfTest.open(true);
	});
	const viewer = page.locator('.ash-sessions-pdf-preview');
	const reader = viewer.locator('.ash-sessions-pdf-continuous');
	const viewport = reader.locator('> .ash-scrollbar-viewport');
	await expect(reader).toBeVisible();
	await viewer.getByRole('button', { name: 'PDF page navigation', exact: true }).click();
	const secondPage = viewer.getByRole('option', { name: 'Page 2', exact: true });
	await secondPage.click();
	await expect(viewer.getByRole('status')).toHaveText('Page 2 of 2');
	await expect.poll(() => viewport.evaluate(element => {
		const row = element.querySelector('.ash-sessions-pdf-stage[data-page-number="2"]')!;
		return element.scrollTop > 0 &&
			element.scrollHeight - element.scrollTop - element.clientHeight < 2 &&
			row.getBoundingClientRect().top - element.getBoundingClientRect().top > element.clientHeight * 0.35;
	})).toBe(true);
	await expect(secondPage).toHaveAttribute('aria-selected', 'true');
	await viewport.evaluate(element => { element.scrollTop = 0; });
	await expect(viewer.getByRole('option', { name: 'Page 1', exact: true })).toHaveAttribute('aria-selected', 'true');
});

test('PDF outline switches with thumbnails and opens nested chapter destinations', async ({ page }) => {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(3, undefined, undefined, [], true), contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?locale=zh-CN');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const viewer = page.locator('.ash-sessions-pdf-preview');
	const toggle = viewer.getByRole('button', { name: 'PDF 页面导航', exact: true });
	const tabs = viewer.getByRole('tablist', { name: 'PDF 页面导航' });
	const thumbnails = tabs.getByRole('tab', { name: '缩略图' });
	const outline = tabs.getByRole('tab', { name: '目录' });
	const tree = viewer.getByRole('tree', { name: '目录' });
	const reader = viewer.locator('.ash-sessions-pdf-continuous');
	const viewport = reader.locator('> .ash-scrollbar-viewport');
	const input = viewer.locator('.ash-sessions-pdf-page-number');

	await expect(tabs).toBeHidden();
	await toggle.click();
	await expect(thumbnails).toHaveAttribute('aria-selected', 'true');
	await expect(viewer.getByRole('tree', { includeHidden: true })).toHaveCount(0);
	await thumbnails.press('ArrowRight');
	await expect(outline).toBeFocused();
	await outline.press('Enter');
	await expect(outline).toHaveAttribute('aria-selected', 'true');
	await expect(viewer.getByRole('tabpanel', { name: '目录' })).toBeVisible();
	await expect(viewer.getByRole('listbox', { name: '页面缩略图' })).toBeHidden();

	const results = tree.getByRole('treeitem', { name: 'Results', exact: true });
	const lower = tree.getByRole('treeitem', { name: 'Lower section', exact: true });
	await expect(results).toHaveAttribute('aria-expanded', 'true');
	await expect(lower).toHaveAttribute('aria-level', '2');
	await expect(tree.getByRole('treeitem', { name: 'External reference' })).toHaveCount(0);
	await results.click();
	await expect(results).toHaveAttribute('aria-expanded', 'false');
	await expect(lower).toBeHidden();
	await results.click();
	await viewer.getByRole('button', { name: '适合宽度', exact: true }).click();
	await tree.getByRole('treeitem', { name: 'Section start' }).click();
	await expect(input).toHaveValue('2');

	const pageOffset = (scrollport = viewport) => scrollport.evaluate(element => {
		const stage = element.querySelector('.ash-sessions-pdf-stage[data-page-number="2"]')!;
		const bounds = stage.getBoundingClientRect();
		return (element.getBoundingClientRect().top - bounds.top) / bounds.height;
	});
	await expect.poll(() => pageOffset()).toBeLessThan(0.05);
	await lower.click();
	await expect.poll(() => pageOffset()).toBeCloseTo(0.45, 1);
	await expect(input).toHaveValue('2');

	await thumbnails.click();
	await expect(tree).toBeHidden();
	await expect(viewer.getByRole('option', { name: '第 2 页', exact: true })).toHaveAttribute('aria-selected', 'true');
	await outline.click();
	await tree.getByRole('treeitem', { name: 'Section start' }).click();
	await tree.press('Home');
	await expect(input).toHaveValue('2');
	await tree.press('Enter');
	await expect(input).toHaveValue('1');
	await tree.press('Escape');
	await expect(tabs).toBeHidden();
	await expect(toggle).toBeFocused();

	await page.evaluate(() => window.aspdfTest.resize(1280, 520));
	await page.evaluate(() => window.aspdfTest.setScrollMode('paged'));
	await expect(reader).toHaveCount(0);
	await expect(viewer).toHaveAttribute('aria-busy', 'false');
	await toggle.click();
	await expect(outline).toHaveAttribute('aria-selected', 'true');
	await tree.getByRole('treeitem', { name: 'Section start' }).click();
	const pagedViewport = viewer.locator('.ash-sessions-pdf-reading-area > .ash-scrollable-element > .ash-scrollbar-viewport');
	await expect(viewer.getByRole('status')).toHaveText('第 2 页，共 3 页');
	await expect.poll(() => pageOffset(pagedViewport)).toBeLessThan(0.05);
	await lower.click();
	await expect.poll(() => pageOffset(pagedViewport)).toBeCloseTo(0.45, 1);
});

test('PDF links stay in the document without appearing in the annotation panel', async ({ page }) => {
	const bytes = pdf(2, undefined, undefined, [
		'<< /Type /Annot /Subtype /Link /Rect [30 220 123 240] /Dest [6 0 R /Fit] >>',
		'<< /Type /Annot /Subtype /Link /Rect [125 220 190 240] /Contents (Citation link) /A << /S /URI /URI (https://example.com) >> >>',
	]);
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: bytes, contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const viewer = page.locator('.ash-sessions-pdf-preview');
	const panel = viewer.locator('.ash-sessions-pdf-annotation-panel');
	const annotations = panel.locator('.ash-sessions-pdf-annotation');
	const comments = viewer.getByRole('button', { name: 'PDF comments', exact: true });
	await expect(viewer.getByRole('status')).toHaveText('Page 1 of 2');
	await expect(panel).toBeHidden();
	await expect(annotations).toHaveCount(0);

	await page.evaluate(() => window.aspdfTest.open());
	await comments.click();
	await panel.getByRole('textbox', { name: 'Annotation text' }).fill('Review note');
	await viewer.getByRole('button', { name: 'Add note', exact: true }).click();
	const note = annotations.getByRole('textbox');
	await expect(note).toHaveValue('Review note');
	await note.fill('Updated review note');
	await annotations.getByRole('button', { name: 'Update', exact: true }).click();
	await viewer.getByRole('button', { name: 'Save changes', exact: true }).click();
	await expect.poll(() => page.evaluate(() => window.aspdfTest.dirty())).toBe(false);

	const rendered = page.waitForResponse(response => response.url().endsWith('/__aspdf_rpc') &&
		['pdf/page', 'pdf/renderPage'].includes(response.request().postDataJSON().method));
	await page.evaluate(() => window.aspdfTest.open(true));
	const { result } = await (await rendered).json();
	expect(result.annotations.map(({ kind, contents }: { kind: string; contents: string; }) => ({ kind, contents }))).toEqual([
		{ kind: 'Link', contents: '' },
		{ kind: 'Link', contents: 'Citation link' },
		{ kind: 'Text', contents: 'Updated review note' },
	]);
	await expect(panel).toBeHidden();
	await comments.click();
	await expect(annotations).toHaveCount(1);
	await expect(note).toHaveValue('Updated review note');
	await expect(note).toBeEditable();
});

for (const locale of ['en', 'zh-CN']) {
	test(`PDF defaults to continuous scrolling and remembers the mode for new files in ${locale}`, async ({ page }) => {
		await page.goto(`/pdfPreview.html?locale=${locale}`);
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(() => window.aspdfTest.open());
		const viewer = page.locator('.ash-sessions-pdf-preview');
		const continuous = viewer.locator('.ash-sessions-pdf-continuous');
		const mode = viewer.getByRole('button', { name: locale === 'en' ? 'Scroll mode' : '滚动模式', exact: true });
		await expect(continuous).toBeVisible();
		await expect(viewer).toHaveAttribute('aria-busy', 'false');
		await mode.click();
		await page.getByRole('menuitemradio', { name: locale === 'en' ? 'Page scrolling' : '按页滚动', exact: true }).click();
		await expect(continuous).toHaveCount(0);
		const preference = await page.evaluate(() => window.aspdfTest.scrollPreference());
		expect(preference.value).toBe('paged');
		expect(JSON.parse(preference.source)['sessions.pdf.scrollMode']).toBe('paged');
		await page.evaluate(() => window.aspdfTest.open(false, 'second.pdf'));
		await expect(viewer).toHaveAttribute('aria-busy', 'false');
		await expect(continuous).toHaveCount(0);
		// Stale per-file modes cannot override the profile preference.
		await page.evaluate(() => window.aspdfTest.restoreViewState({ page: 2, scrollMode: 'continuous' }));
		await expect(viewer.locator('.ash-sessions-pdf-page-number')).toHaveValue('2');
		await expect(continuous).toHaveCount(0);
		await expect(page.evaluate(() => window.aspdfTest.setScrollMode('invalid'))).rejects.toThrow();
		expect((await page.evaluate(() => window.aspdfTest.scrollPreference())).value).toBe('paged');
		await mode.click();
		await page.getByRole('menuitemradio', { name: locale === 'en' ? 'Continuous scrolling' : '连续滚动', exact: true }).click();
		await expect(continuous).toBeVisible();
		await page.evaluate(() => window.aspdfTest.open(false, 'third.pdf'));
		await expect(continuous).toBeVisible();
		await expect(viewer).toHaveAttribute('aria-busy', 'false');
		await page.evaluate(() => window.aspdfTest.restoreViewState({ page: 2, scrollMode: 'paged' }));
		await expect(viewer.locator('.ash-sessions-pdf-page-number')).toHaveValue('2');
		await expect(continuous).toBeVisible();
	});
}

for (const locale of ['en', 'zh-CN']) {
	test(`aspdf reads, annotates, saves and reopens through the native PDF service in ${locale}`, async ({ page }, testInfo) => {
		const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
		await page.goto(`/pdfPreview.html?scrollMode=paged&locale=${locale}`);
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(() => window.aspdfTest.open());
		const viewer = page.locator('.ash-sessions-pdf-preview');
		const commentsName = locale === 'zh-CN' ? 'PDF 评论' : 'PDF comments';
		const comments = viewer.getByRole('button', { name: commentsName, exact: true });
		await expect(viewer).toHaveAttribute('aria-label', /PDF/);
		await expect(viewer.locator('img')).toHaveJSProperty('naturalWidth', 1200);
		await expect(viewer.locator('.ash-sessions-pdf-text')).toContainText('aspdf native review');
		await comments.click();
		await viewer.getByRole('textbox', { name: locale === 'zh-CN' ? '批注内容' : 'Annotation text' }).fill('Check this evidence');
		await viewer.getByRole('button', { name: locale === 'zh-CN' ? '添加便签' : 'Add note', exact: true }).click();
		await expect(viewer.locator('.ash-sessions-pdf-annotation textarea')).toHaveValue('Check this evidence');
		expect(await page.evaluate(() => window.aspdfTest.dirty())).toBe(true);
		await expect(viewer.getByRole('button', { name: locale === 'zh-CN' ? '撤销' : 'Undo', exact: true })).toHaveCount(0);
		await viewer.locator('.ash-sessions-pdf-page').press('ControlOrMeta+z');
		await expect(viewer.locator('.ash-sessions-pdf-annotation')).toHaveCount(0);
		await viewer.locator('.ash-sessions-pdf-page').press('ControlOrMeta+Shift+z');
		await expect(viewer.locator('.ash-sessions-pdf-annotation textarea')).toHaveValue('Check this evidence');
		await viewer.getByRole('button', { name: locale === 'zh-CN' ? '保存修改' : 'Save changes', exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
		expect(await page.evaluate(() => window.aspdfTest.saved())).toEqual({ changed: true, pdf: true });
		await page.evaluate(() => window.aspdfTest.open());
		await expect(viewer.locator('.ash-sessions-pdf-annotation textarea')).toHaveValue('Check this evidence');
		await comments.click();
		await viewer.locator('.ash-sessions-pdf-annotations textarea').first().fill('Unsaved review');
		await viewer.getByRole('button', { name: locale === 'zh-CN' ? '添加便签' : 'Add note', exact: true }).click();
		await expect(viewer.locator('.ash-sessions-pdf-annotation')).toHaveCount(2);
		await page.evaluate(() => window.aspdfTest.externalWrite());
		await viewer.getByRole('button', { name: locale === 'zh-CN' ? '保存修改' : 'Save changes', exact: true }).click();
		const failure = locale === 'zh-CN' ? '无法完成 PDF 操作：' : 'Could not complete the PDF operation: ';
		await expect.poll(() => page.evaluate(() => window.aspdfTest.errors())).toEqual([`${failure}File changed since it was read: file:///fixture/review.pdf`]);
		expect(await page.evaluate(() => window.aspdfTest.dirty())).toBe(true);
		expect(await page.evaluate(() => window.aspdfTest.hasExternalBytes())).toBe(true);
		await page.evaluate(() => window.aspdfTest.revert());
		await expect.poll(() => page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
		await expect(viewer.locator('.ash-sessions-pdf-annotation')).toHaveCount(0);
		await page.evaluate(() => window.aspdfTest.highContrast());
		await testInfo.attach(`aspdf-${locale}`, { body: await page.screenshot(), contentType: 'image/png' });
		await page.evaluate(() => window.aspdfTest.open(true));
		await comments.click();
		await viewer.locator('.ash-sessions-pdf-annotations textarea').first().fill('Copy review');
		await viewer.getByRole('button', { name: locale === 'zh-CN' ? '添加便签' : 'Add note', exact: true }).click();
		await expect(viewer.locator('.ash-sessions-pdf-annotation textarea')).toHaveValue('Copy review');
		await viewer.getByRole('button', { name: locale === 'zh-CN' ? '保存副本' : 'Save a copy', exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
		await page.evaluate(() => window.aspdfTest.open(false, 'review-copy.pdf'));
		await expect(viewer.locator('.ash-sessions-pdf-annotation textarea')).toHaveValue('Copy review');
		await page.evaluate(() => window.aspdfTest.open());
		await expect(viewer.locator('.ash-sessions-pdf-annotation')).toHaveCount(0);
		expect(await page.evaluate(() => window.aspdfTest.hasExternalBytes())).toBe(true);
		await page.evaluate(() => window.aspdfTest.split());
		const first = page.locator('#viewer .ash-sessions-pdf-preview');
		const second = page.locator('#split .ash-sessions-pdf-preview');
		await first.getByRole('button', { name: commentsName, exact: true }).click();
		await first.locator('.ash-sessions-pdf-annotations textarea').first().fill('Shared review');
		await first.getByRole('button', { name: locale === 'zh-CN' ? '添加便签' : 'Add note', exact: true }).click();
		await expect(second.locator('.ash-sessions-pdf-annotation textarea')).toHaveValue('Shared review');
		await page.evaluate(() => window.aspdfTest.closeFirst());
		await expect(second.locator('.ash-sessions-pdf-text')).toContainText('aspdf native review');
		await second.getByRole('button', { name: locale === 'zh-CN' ? '保存修改' : 'Save changes', exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
		expect(errors).toEqual([]);
	});
}


for (const locale of ['en', 'zh-CN']) {
	test(`PDF toolbar jumps pages, fits, draws, erases and saves text in ${locale}`, async ({ page }, testInfo) => {
		await page.goto(`/pdfPreview.html?scrollMode=paged&regions=2&locale=${locale}`);
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(() => window.aspdfTest.open());
		const viewer = page.locator('.ash-sessions-pdf-preview');
		const label = (en: string, zh: string) => locale === 'zh-CN' ? zh : en;
		const button = (en: string, zh: string) => viewer.getByRole('button', { name: label(en, zh), exact: true });
		const number = viewer.getByRole('textbox', { name: label('Page number', '页码'), exact: true });
		await expect(number).toHaveValue('1');
		await expect(number).toBeEnabled();
		const previousPage = (await button('Previous page', '上一页').boundingBox())!;
		const pageNumber = (await number.boundingBox())!;
		expect(pageNumber.width).toBe(pageNumber.height);
		expect(pageNumber.height).toBe(previousPage.height);
		await expect(viewer.locator('.ash-sessions-pdf-pagination')).toHaveText('/2');
		await expect(viewer.locator('.ash-sessions-pdf-brand')).toHaveCount(0);
		await expect(button('Save changes', '保存修改')).toBeDisabled();
		await number.fill('2'); await number.press('Enter');
		await expect(viewer.locator('[role="status"]')).toHaveText(label('Page 2 of 2', '第 2 页，共 2 页'));
		await expect(button('Next page', '下一页')).toBeDisabled();
		for (const invalid of ['0', '3', '1.5', '1e0', '']) {
			await number.fill(invalid); await number.press('Enter'); await expect(number).toHaveValue('2');
		}
		await number.fill('1'); await number.press('Enter');
		await expect(viewer.getByRole('status')).toHaveText(label('Page 1 of 2', '第 1 页，共 2 页'));
		await expect(button('Previous page', '上一页')).toBeDisabled();
		const surface = viewer.locator('.ash-sessions-pdf-page');
		const stage = viewer.locator('.ash-sessions-pdf-stage');
		await expect.poll(async () => {
			const bounds = await stage.boundingBox(); const container = await surface.boundingBox();
			return bounds!.height <= container!.height && bounds!.width <= container!.width;
		}).toBe(true);
		const glyph = stage.locator('.ash-sessions-pdf-text span').first();
		const glyphPosition = async () => {
			await expect(glyph).toBeVisible();
			const pageBounds = (await stage.boundingBox())!;
			const glyphBounds = (await glyph.boundingBox())!;
			return { x: (glyphBounds.x - pageBounds.x) / pageBounds.width, y: (glyphBounds.y - pageBounds.y) / pageBounds.height };
		};
		const fittedGlyph = await glyphPosition();
		await button('Fit width', '适合宽度').click();
		const width = (await stage.boundingBox())!.width;
		const enlargedGlyph = await glyphPosition();
		expect(enlargedGlyph.x).toBeCloseTo(fittedGlyph.x, 3);
		expect(enlargedGlyph.y).toBeCloseTo(fittedGlyph.y, 3);
		await button('Fit page', '适合页面').click();
		expect((await stage.boundingBox())!.width).toBeLessThan(width);
		await surface.locator('> .ash-scrollbar-viewport').evaluate(element => { element.scrollTop = 0; });
		await viewer.locator('.ash-sessions-pdf-text').evaluate(element => {
			const range = element.ownerDocument.createRange(); range.selectNodeContents(element);
			const selection = element.ownerDocument.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
		});
		await button('Highlight selection', '高亮选区').click();
		await expect(viewer.locator('.ash-sessions-pdf-annotation')).toHaveCount(1);
		await button('Draw', '绘制').click();
		await expect(button('Draw', '绘制')).toHaveAttribute('aria-pressed', 'true');
		const bounds = (await stage.boundingBox())!;
		await page.mouse.move(bounds.x + bounds.width * 0.2, bounds.y + bounds.height * 0.3);
		await page.mouse.down();
		await page.mouse.move(bounds.x + bounds.width * 0.4, bounds.y + bounds.height * 0.35, { steps: 8 });
		await page.mouse.up();
		await expect(viewer.locator('.ash-sessions-pdf-annotation')).toHaveCount(2);
		await button('Erase highlights and drawings', '擦除高亮和绘制笔迹').click();
		await button('Erase drawing', '擦除绘制笔迹').click();
		await expect(viewer.locator('.ash-sessions-pdf-annotation')).toHaveCount(1);
		await expect(stage.locator('.ash-sessions-pdf-annotation-pixels')).toHaveCount(1);
		await button('Draw', '绘制').click();
		await surface.press('Space'); await surface.press('ArrowRight'); await surface.press('ArrowDown'); await surface.press('Enter');
		await expect(viewer.locator('.ash-sessions-pdf-annotation')).toHaveCount(2);
		await button('Erase highlights and drawings', '擦除高亮和绘制笔迹').click();
		await button('Erase drawing', '擦除绘制笔迹').focus(); await page.keyboard.press('Enter');
		await expect(viewer.locator('.ash-sessions-pdf-annotation')).toHaveCount(1);
		await button('Add text box', '添加文本框').click();
		await surface.press('Enter');
		const text = viewer.getByRole('textbox', { name: label('Text box', '文本框'), exact: true });
		await expect(text).toBeFocused();
		await text.fill('Review 文本批注'); await text.press('ControlOrMeta+Enter');
		await expect(viewer.locator('.ash-sessions-pdf-text-editor')).toHaveCount(0);
		await expect(viewer.locator('.ash-sessions-pdf-annotation textarea').last()).toHaveValue('Review 文本批注');
		await button('Save changes', '保存修改').click();
		await expect.poll(() => page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
		await page.evaluate(() => window.aspdfTest.open());
		await expect(viewer.locator('.ash-sessions-pdf-annotation')).toHaveCount(2);
		await expect(viewer.locator('.ash-sessions-pdf-annotation textarea').last()).toHaveValue('Review 文本批注');
		await expect(viewer.locator('.ash-sessions-pdf-text')).toContainText('aspdf native review');
		await button('Erase highlights and drawings', '擦除高亮和绘制笔迹').click();
		await expect(viewer.locator('.ash-sessions-pdf-erase-target')).toHaveCount(1);
		await button('Erase highlight', '擦除高亮').focus(); await page.keyboard.press('Enter');
		await expect(viewer.locator('.ash-sessions-pdf-annotation')).toHaveCount(1);
		await surface.press('Escape');
		await page.setViewportSize({ width: 560, height: 900 });
		const toolbar = viewer.locator('.ash-sessions-pdf-controls');
		const rect = (await toolbar.boundingBox())!;
		for (const action of await toolbar.getByRole('button').all()) {
			const bounds = (await action.boundingBox())!;
			expect(bounds.y + bounds.height).toBeLessThanOrEqual(rect.y + rect.height);
			await expect(action.locator('.ash-button-label')).toBeHidden();
		}
		await testInfo.attach(`pdf-toolbar-${locale}`, { body: await page.screenshot(), contentType: 'image/png' });
	});
}

test('Erasing new ink only clears the PDF save state when every page matches the saved file', async ({ page }) => {
	await page.goto('/pdfPreview.html?regions=2&scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	const viewer = page.locator('.ash-sessions-pdf-preview');
	const surface = viewer.locator('.ash-sessions-pdf-page:visible');
	const button = (name: string) => viewer.getByRole('button', { name, exact: true });
	const save = button('Save changes');
	const draw = button('Draw');
	const eraser = button('Erase highlights and drawings');
	const ink = button('Erase drawing');
	const addInk = async () => {
		await draw.click();
		await surface.press('Space');
		await surface.press('ArrowRight');
		await surface.press('Enter');
		await expect(save).toBeEnabled();
		await eraser.click();
		await expect(ink).toHaveCount(1);
	};
	await expect(save).toBeDisabled();
	await addInk();
	await button('Next page').click();
	await expect(surface.locator('[data-page-number="2"]')).toBeVisible();
	await addInk();
	await ink.click();
	await expect(ink).toHaveCount(0);
	await expect(save).toBeEnabled();
	await button('Previous page').click();
	await ink.click();
	await expect(ink).toHaveCount(0);
	await expect(save).toBeDisabled();
	await surface.press('ControlOrMeta+s');
	expect(await page.evaluate(() => window.aspdfTest.saved())).toEqual({ changed: false, pdf: true });
	await surface.press('ControlOrMeta+z');
	await expect(ink).toHaveCount(1);
	await expect(save).toBeEnabled();
	await surface.press('ControlOrMeta+Shift+z');
	await expect(ink).toHaveCount(0);
	await expect(save).toBeDisabled();
});

test('Hovering the PDF eraser leaves multiline highlights readable', async ({ page }) => {
	const stream = 'BT /F1 18 Tf 30 220 Td (First highlighted line) Tj 0 -24 Td (Second line) Tj ET';
	const highlight = '<< /Type /Annot /Subtype /Highlight /Rect [30 192 200 236] /QuadPoints [30 236 200 236 30 216 200 216 30 212 130 212 30 192 130 192] /C [1 0.85 0.3] >>';
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(2, undefined, stream, [highlight]), contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	const stage = page.locator('.ash-sessions-pdf-continuous [data-page-number="1"]');
	const content = stage.locator('.ash-sessions-pdf-text-content:not([inert])');
	await expect(content).toContainText('First highlighted line');
	const paper = await stage.screenshot();
	await content.evaluate(element => element.ownerDocument.getSelection()!.selectAllChildren(element));
	await page.getByRole('button', { name: 'Erase highlights and drawings', exact: true }).click();
	const target = stage.getByRole('button', { name: 'Erase highlight', exact: true });
	await target.hover();
	await expect(stage.locator('.ash-sessions-pdf-selection > div')).toHaveCount(0);
	expect((await stage.screenshot()).equals(paper)).toBe(true);
	await expect(target).toHaveCSS('cursor', await stage.evaluate(element => getComputedStyle(element).cursor));
	expect(await page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
	await page.keyboard.press('Tab');
	await target.focus();
	await expect(target).toHaveCSS('outline-style', 'solid');
	await expect(target).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	await target.press('Enter');
	await expect(target).toHaveCount(0);
	await expect(content).toContainText('Second line');
});

test('Erasing a PDF annotation patches its pixels and preserves both pages', async ({ page }) => {
	const highlight = '<< /Type /Annot /Subtype /Highlight /Rect [30 215 180 236] /QuadPoints [30 236 180 236 30 215 180 215] /C [1 0.85 0.3] >>';
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(2, undefined, undefined, [highlight], false, '540 280'), contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?regions=2');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	const reader = page.locator('.ash-sessions-pdf-continuous');
	const first = reader.locator('[data-page-number="1"]');
	const second = reader.locator('[data-page-number="2"]');
	const raster = '.ash-sessions-pdf-rasters > img:not(.ash-sessions-pdf-page-detail)';
	await expect(first.locator(raster)).toBeVisible();
	await expect(second.locator(raster)).toBeAttached();
	const glyph = first.locator('.ash-sessions-pdf-text-content > span').first();
	await expect(glyph).toBeAttached();
	const original = await Promise.all([first.locator(raster), glyph, second.locator(raster)].map(locator => locator.elementHandle()));
	await page.getByRole('button', { name: 'Erase highlights and drawings', exact: true }).click();
	const target = first.getByRole('button', { name: 'Erase highlight', exact: true });
	const mark = (await target.boundingBox())!;
	const before = await page.screenshot({ clip: mark });
	const requests: { method: string; params: { clipToEdit?: boolean; }; }[] = [];
	const response = page.waitForResponse(r => r.url().endsWith('/__aspdf_rpc') && r.request().postDataJSON().method === 'pdf/page');
	page.on('request', request => { if (request.url().endsWith('/__aspdf_rpc')) { requests.push(request.postDataJSON()); } });
	await target.click();
	await expect(target).toHaveCount(0);
	expect((await page.screenshot({ clip: mark })).equals(before)).toBe(false);
	expect(await Promise.all(original.map(item => item!.evaluate(node => node.isConnected)))).toEqual([true, true, true]);
	const edits = requests.filter(request => request.method === 'pdf/page');
	expect(edits).toHaveLength(1);
	expect(edits[0].params.clipToEdit).toBe(true);
	const { result: { imageRegion: region } } = await (await response).json() as { result: { imageRegion: { x: number; y: number; width: number; height: number; }; }; };
	expect(region.width).toBeLessThan(1000);
	expect(region.height).toBeLessThan(200);
	expect(requests.filter(request => request.method === 'pdf/renderPage')).toEqual([]);
	await expect(first.locator('.ash-sessions-pdf-text-content')).toContainText('aspdf native review');
	// Compare native pixels at the raster's own density, independent of fractional screen scaling.
	const erased = await first.locator('.ash-sessions-pdf-annotation-pixels').evaluateHandle((element, clip) => {
		return (element as HTMLCanvasElement).getContext('2d')!.getImageData(clip.x, clip.y, clip.width, clip.height).data;
	}, region);
	await page.getByRole('button', { name: 'Save changes', exact: true }).click();
	await expect.poll(() => page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
	await page.evaluate(() => window.aspdfTest.open());
	await expect(first.locator(raster)).toBeVisible();
	const difference = await first.locator(raster).evaluate((image, { clip, reference }) => {
		const canvas = document.createElement('canvas');
		canvas.width = clip.width; canvas.height = clip.height;
		const context = canvas.getContext('2d')!;
		context.drawImage(image as HTMLImageElement, -clip.x, -clip.y);
		const reopened = context.getImageData(0, 0, clip.width, clip.height).data;
		return reopened.reduce((maximum, value, i) => Math.max(maximum, Math.abs(value - reference[i])), 0);
	}, { clip: region, reference: erased });
	await erased.dispose();
	// Clipping a glyph can round an antialiased edge by one 8-bit level.
	expect(difference).toBeLessThanOrEqual(1);
});

test('Highlight, ink and text update only their annotation regions in continuous view', async ({ page }) => {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(2, undefined, undefined, [], false, '540 280'), contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?regions=2');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	await page.evaluate(() => window.aspdfTest.split());
	const viewer = page.locator('#viewer');
	const peer = page.locator('#split');
	const reader = viewer.locator('.ash-sessions-pdf-continuous');
	const first = reader.locator('[data-page-number="1"]');
	const second = reader.locator('[data-page-number="2"]');
	const raster = '.ash-sessions-pdf-rasters > img:not(.ash-sessions-pdf-page-detail)';
	const glyphs = first.locator('.ash-sessions-pdf-text-content > span');
	await expect(glyphs.first()).toBeVisible();
	await expect(second.locator(raster)).toBeAttached();
	const peerPage = peer.locator('.ash-sessions-pdf-continuous [data-page-number="1"]');
	await expect(peerPage.locator(raster)).toBeAttached();
	await viewer.getByRole('button', { name: 'PDF page navigation', exact: true }).click();
	const thumbnails = viewer.locator('.ash-sessions-pdf-thumbnails .ash-list-row img');
	await expect.poll(() => thumbnails.evaluateAll(images => images.length === 2 && images.every(img => (img as HTMLImageElement).naturalWidth > 0))).toBe(true);
	const nodes = await Promise.all([first.locator(raster), glyphs.first(), second.locator(raster), peerPage.locator(raster), thumbnails.first()].map(locator => locator.elementHandle()));
	const button = (name: string) => viewer.getByRole('button', { name, exact: true });
	const renders: string[] = [];
	page.on('request', request => {
		if (!request.url().endsWith('/__aspdf_rpc')) { return; }
		const { method, params } = request.postDataJSON();
		if ((method === 'pdf/renderPage' && !params.region) || (method === 'pdf/page' && !params.clipToEdit && !params.historyRaster)) { renders.push(method); }
	});
	let count = 0;
	const checkEdit = async (kind: string, action: () => Promise<void>) => {
		const oldThumbnail = await thumbnails.first().getAttribute('src');
		const reply = page.waitForResponse(result => result.url().endsWith('/__aspdf_rpc') && result.request().postDataJSON().params.edit?.kind === kind);
		await action();
		const { result } = await (await reply).json();
		expect(result.characters).toEqual([]);
		expect(result.imageRegion.width).toBeLessThan(result.width / 2);
		expect(result.imageRegion.height).toBeLessThan(result.height / 2);
		await expect(viewer.locator('.ash-sessions-pdf-annotation')).toHaveCount(++count);
		await expect(peer.locator('.ash-sessions-pdf-annotation')).toHaveCount(count);
		await expect(peerPage.locator('.ash-sessions-pdf-annotation-pixels')).toHaveCount(1);
		await expect(first.locator('.ash-sessions-pdf-annotation-pixels')).toHaveCount(1);
		await expect.poll(() => thumbnails.first().getAttribute('src')).not.toBe(oldThumbnail);
		expect(await Promise.all(nodes.map(item => item!.evaluate(node => node.isConnected)))).toEqual([true, true, true, true, true]);
		expect(renders).toEqual([]);
	};
	await first.locator('.ash-sessions-pdf-text-content').evaluate(element => element.ownerDocument.getSelection()!.selectAllChildren(element));
	await checkEdit('highlight', () => button('Highlight selection').click());
	expect(await first.evaluate(element => element.ownerDocument.getSelection()?.toString())).toBe('');
	await button('Draw').click();
	const bounds = (await first.boundingBox())!;
	await checkEdit('ink', async () => {
		await page.mouse.move(bounds.x + bounds.width * 0.2, bounds.y + bounds.height * 0.21);
		await page.mouse.down();
		await page.mouse.move(bounds.x + bounds.width * 0.35, bounds.y + bounds.height * 0.28, { steps: 8 });
		await page.mouse.up();
	});
	await button('Add text box').click();
	await first.click({ position: { x: bounds.width * 0.33, y: bounds.height * 0.33 } });
	const input = first.getByRole('textbox', { name: 'Text box' });
	await input.fill('Review 文本');
	await checkEdit('text', () => input.press('ControlOrMeta+Enter'));
	// Undo and redo each kind through the editor, including a no-op at both ends.
	for (const [key, counts] of [['ControlOrMeta+z', [2, 1, 0, 0]], ['ControlOrMeta+Shift+z', [1, 2, 3, 3]]] as const) {
		for (const expected of counts) {
			await reader.press(key);
			await expect(viewer.locator('.ash-sessions-pdf-annotation')).toHaveCount(expected);
			await expect(peer.locator('.ash-sessions-pdf-annotation')).toHaveCount(expected);
			expect(await Promise.all(nodes.map(item => item!.evaluate(node => node.isConnected)))).toEqual([true, true, true, true, true]);
			expect(renders).toEqual([]);
		}
	}
	await button('Save changes').click();
	await expect.poll(() => page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
	await page.evaluate(() => window.aspdfTest.open());
	await expect(viewer.locator('.ash-sessions-pdf-annotation')).toHaveCount(3);
	await expect(viewer.locator('.ash-sessions-pdf-annotation textarea').last()).toHaveValue('Review 文本');
});

test('Undo and redo on another PDF page retain the current page and its text', async ({ page }) => {
	await page.goto('/pdfPreview.html?scrollMode=paged&regions=2');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	const viewer = page.locator('#viewer');
	const surface = viewer.locator('.ash-sessions-pdf-page:visible');
	const annotations = viewer.locator('.ash-sessions-pdf-annotation');
	const pageNumber = viewer.getByRole('textbox', { name: 'Page number', exact: true });
	await viewer.getByRole('button', { name: 'Draw', exact: true }).click();
	await surface.press('Space'); await surface.press('ArrowRight'); await surface.press('Enter');
	await expect(annotations).toHaveCount(1);
	await viewer.getByRole('button', { name: 'Next page', exact: true }).click();
	await expect(surface.locator('[data-page-number="2"] .ash-sessions-pdf-text-content > span').first()).toBeVisible();
	const base = await surface.locator('.ash-sessions-pdf-rasters > img').first().elementHandle();
	const glyph = await surface.locator('.ash-sessions-pdf-text-content > span').first().elementHandle();
	const repaints: string[] = [];
	page.on('request', request => {
		if (!request.url().endsWith('/__aspdf_rpc')) { return; }
		const { method, params } = request.postDataJSON();
		if ((method === 'pdf/page' && !params.historyRaster && !params.clipToEdit) || (method === 'pdf/renderPage' && !params.region)) {
			repaints.push(method);
		}
	});
	for (const [key, dirty] of [['ControlOrMeta+z', false], ['ControlOrMeta+Shift+z', true]] as const) {
		await surface.press(key);
		await expect.poll(() => page.evaluate(() => window.aspdfTest.dirty())).toBe(dirty);
		await expect(pageNumber).toHaveValue('2');
		await expect(annotations).toHaveCount(0);
		expect(await base!.evaluate(node => node.isConnected)).toBe(true);
		expect(await glyph!.evaluate(node => node.isConnected)).toBe(true);
		expect(repaints).toEqual([]);
	}
	await viewer.getByRole('button', { name: 'Previous page', exact: true }).click();
	await expect(annotations).toHaveCount(1);
});

test('PDF page number widens to fit four digits', async ({ page }) => {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(1000), contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	const viewer = page.locator('.ash-sessions-pdf-preview');
	const number = viewer.getByRole('textbox', { name: 'Page number', exact: true });
	await number.fill('1000');
	await number.press('Enter');
	await expect(viewer.getByRole('status')).toHaveText('Page 1000 of 1000');
	const bounds = (await number.boundingBox())!;
	expect(bounds.width).toBeGreaterThan(bounds.height);
	expect(await number.evaluate(input => input.scrollWidth)).toBe(await number.evaluate(input => input.clientWidth));
});

for (const locale of ['en', 'zh-CN']) {
	test(`PDF reading viewport centers native pages and owns scrolling in ${locale}`, async ({ page }, testInfo) => {
		await page.setViewportSize({ width: 1440, height: 960 });
		await page.goto(`/pdfPreview.html?scrollMode=paged&locale=${locale}`);
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(() => window.aspdfTest.open(true));
		await page.evaluate(() => window.aspdfTest.resize(1400, 860));
		const viewer = page.locator('.ash-sessions-pdf-preview');
		const content = viewer.locator('.ash-sessions-pdf-content');
		const reader = viewer.locator('.ash-sessions-pdf-page');
		const viewport = reader.locator('> .ash-scrollbar-viewport');
		const stage = viewer.locator('.ash-sessions-pdf-stage');
		const controls = viewer.locator('.ash-sessions-pdf-controls');
		const fitWidth = () => controls.getByRole('button', { name: locale === 'zh-CN' ? '适合宽度' : 'Fit width', exact: true });
		const fitPage = () => controls.getByRole('button', { name: locale === 'zh-CN' ? '适合页面' : 'Fit page', exact: true });
		const centered = async (): Promise<boolean> => {
			const sheet = (await stage.boundingBox())!;
			const frame = (await viewport.boundingBox())!;
			return Math.abs(sheet.x + sheet.width / 2 - frame.x - frame.width / 2) < 1
				&& Math.abs(sheet.y + sheet.height / 2 - frame.y - frame.height / 2) < 1
				&& sheet.x >= frame.x + 11 && sheet.y >= frame.y + 11
				&& sheet.x + sheet.width <= frame.x + frame.width - 11
				&& sheet.y + sheet.height <= frame.y + frame.height - 11;
		};
		const panel = viewer.locator('.ash-sessions-pdf-annotation-panel');
		await expect(panel).toBeHidden();
		await viewer.getByRole('button', { name: locale === 'zh-CN' ? 'PDF 评论' : 'PDF comments', exact: true }).click();
		await expect(panel).toBeVisible();
		await expect.poll(centered).toBe(true);
		const container = (await content.boundingBox())!;
		const frame = (await reader.boundingBox())!;
		expect(frame.width + (await panel.boundingBox())!.width).toBeCloseTo(container.width, 0);
		expect(await viewport.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
		await testInfo.attach(`pdf-centered-${locale}`, { body: await page.screenshot(), contentType: 'image/png' });
		if (locale === 'en') {
			for (const scheme of ['light', 'dark', 'hcDark', 'hcLight'] as const) {
				await page.evaluate(scheme => window.aspdfTest.colorTheme(scheme), scheme);
				await expect.poll(centered).toBe(true);
				await testInfo.attach(`pdf-paper-${scheme}`, { body: await page.screenshot(), contentType: 'image/png' });
			}
			await page.evaluate(() => window.aspdfTest.colorTheme('dark'));
		}


		await fitWidth().click();
		await expect.poll(() => viewport.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
		const track = reader.locator('> .ash-scrollbar-track-vertical');
		const trackBounds = (await track.boundingBox())!;
		expect(trackBounds.x + trackBounds.width).toBeCloseTo(frame.x + frame.width, 0);
		const toolbarTop = (await controls.boundingBox())!.y;
		await reader.hover(); await page.mouse.wheel(0, 480);
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
		expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0);
		expect((await controls.boundingBox())!.y).toBe(toolbarTop);
		await reader.press('End');
		await expect.poll(() => viewport.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1);
		await testInfo.attach(`pdf-bottom-${locale}`, { body: await page.screenshot(), contentType: 'image/png' });
		await controls.getByRole('button', { name: locale === 'zh-CN' ? '下一页' : 'Next page', exact: true }).click();
		await expect(viewer.locator('.ash-sessions-pdf-page-number')).toHaveValue('2');
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBe(0);
		await reader.press('PageDown');
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
		await fitPage().click();
		await expect.poll(centered).toBe(true);
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBe(0);

		await page.evaluate(() => window.aspdfTest.resize(560, 480));
		await expect.poll(centered).toBe(true);
		await expect(panel).toBeVisible();
		await testInfo.attach(`pdf-centered-narrow-${locale}`, { body: await page.screenshot(), contentType: 'image/png' });
		await page.evaluate(() => window.aspdfTest.resize(1400, 860));
		await expect.poll(centered).toBe(true);
	});
}

for (const locale of ['en', 'zh-CN']) {
	test(`PDF wheel and keyboard turn pages at scroll boundaries in ${locale}`, async ({ page }) => {
		await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(3), contentType: 'application/pdf' }));
		await page.setViewportSize({ width: 1440, height: 960 });
		await page.goto(`/pdfPreview.html?scrollMode=paged&locale=${locale}`);
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(readOnly => window.aspdfTest.open(readOnly), locale === 'en');
		await page.evaluate(() => window.aspdfTest.resize(1400, 860));
		const viewer = page.locator('.ash-sessions-pdf-preview');
		const reader = viewer.locator('.ash-sessions-pdf-page');
		const viewport = reader.locator('> .ash-scrollbar-viewport');
		const number = viewer.locator('.ash-sessions-pdf-page-number');
		const rendered = viewer.locator('[role="status"]');
		const status = (number: number) => locale === 'en' ? `Page ${number} of 3` : `第 ${number} 页，共 3 页`;
		await expect(rendered).toHaveText(status(1));
		await reader.hover();
		await page.mouse.wheel(0, -120);
		await expect(number).toHaveValue('1');
		await reader.dispatchEvent('wheel', { deltaY: 120, shiftKey: true });
		await expect(number).toHaveValue('1');
		// Keep one trackpad gesture alive across the async page render.
		await reader.evaluate(async element => {
			for (let index = 0; index < 40; index++) {
				element.dispatchEvent(new WheelEvent('wheel', { deltaY: 20, bubbles: true, cancelable: true }));
				await new Promise(resolve => setTimeout(resolve, 20));
			}
		});
		await expect(rendered).toHaveText(status(2));
		// An idle interval starts a new wheel gesture.
		await page.waitForTimeout(240);
		await page.mouse.wheel(0, 120);
		await expect(rendered).toHaveText(status(3));
		await page.mouse.wheel(0, -120);
		await expect(rendered).toHaveText(status(2));
		await reader.press('PageUp');
		await expect(rendered).toHaveText(status(1));
		await reader.press('PageDown');
		await expect(rendered).toHaveText(status(2));
		await viewer.getByRole('button', { name: locale === 'en' ? 'Fit width' : '适合宽度', exact: true }).click();
		await expect.poll(() => viewport.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(100);
		await reader.hover();
		await page.waitForTimeout(240);
		await page.mouse.wheel(0, 120);
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
		await expect(number).toHaveValue('2');
		await reader.press('End');
		await expect.poll(() => viewport.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1);
		await page.mouse.wheel(0, 120);
		await expect(rendered).toHaveText(status(3));
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBe(0);
		await reader.press('PageUp');
		await expect(rendered).toHaveText(status(2));
		await expect.poll(() => viewport.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1);
		await reader.press('Home');
		await reader.hover();
		await page.mouse.wheel(0, -120);
		await expect(rendered).toHaveText(status(1));
		await reader.press('Home');
		await reader.press('PageUp');
		await expect(number).toHaveValue('1');
	});
}

for (const locale of ['en', 'zh-CN']) {
	test(`PDF continuous mode reuses the menu and virtual scrolling in ${locale}`, async ({ page }, testInfo) => {
		await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(20), contentType: 'application/pdf' }));
		await page.setViewportSize({ width: 1440, height: 960 });
		await page.goto(`/pdfPreview.html?scrollMode=paged&locale=${locale}`);
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(() => window.aspdfTest.open());
		await page.evaluate(() => window.aspdfTest.resize(1400, 860));
		const viewer = page.locator('.ash-sessions-pdf-preview');
		const mode = viewer.getByRole('button', { name: locale === 'en' ? 'Scroll mode' : '滚动模式', exact: true });
		const continuousLabel = locale === 'en' ? 'Continuous scrolling' : '连续滚动';
		const pagedLabel = locale === 'en' ? 'Page scrolling' : '按页滚动';
		const number = viewer.locator('.ash-sessions-pdf-page-number');
		await expect(mode).toHaveAttribute('aria-haspopup', 'menu');
		await mode.click();
		await expect(page.getByRole('menuitemradio', { name: pagedLabel, exact: true })).toHaveAttribute('aria-checked', 'true');
		await page.getByRole('menuitemradio', { name: continuousLabel, exact: true }).click();
		const continuous = viewer.locator('.ash-sessions-pdf-continuous');
		const viewport = continuous.locator('> .ash-scrollbar-viewport');
		await expect(continuous).toBeVisible();
		await expect(continuous.locator('img').first()).toHaveJSProperty('naturalWidth', 1200);
		await expect(number).toHaveValue('1');
		const frame = (await viewport.boundingBox())!;
		await continuous.hover();
		await page.mouse.wheel(0, frame.height * 0.8);
		await expect(number).toHaveValue('2');
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(frame.height * 0.5);
		await expect.poll(async () => {
			const pages = await continuous.locator('.ash-sessions-pdf-stage').evaluateAll(elements => elements.map(element => element.getBoundingClientRect()));
			return pages.filter(rect => rect.bottom > frame.y && rect.top < frame.y + frame.height).length;
		}).toBeGreaterThanOrEqual(2);
		await expect.poll(() => continuous.locator('img').count()).toBeGreaterThanOrEqual(2);
		expect(await continuous.locator('img').count()).toBeLessThan(6);
		await continuous.locator('[data-page-number="1"]').dispatchEvent('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0 });
		await expect(number).toHaveValue('1');
		await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
		await expect(number).toHaveValue('1');
		await page.mouse.wheel(0, 1);
		await expect(number).toHaveValue('2');
		await testInfo.attach(`pdf-continuous-${locale}`, { body: await page.screenshot(), contentType: 'image/png' });
		await mode.click();
		await expect(page.getByRole('menuitemradio', { name: continuousLabel, exact: true })).toHaveAttribute('aria-checked', 'true');
		await page.getByRole('menuitemradio', { name: pagedLabel, exact: true }).click();
		await expect(continuous).toHaveCount(0);
		await expect(number).toHaveValue('2');
		await expect(viewer.locator('img')).toHaveCount(1);
		await mode.focus(); await mode.press('ArrowDown');
		await page.getByRole('menuitemradio', { name: continuousLabel, exact: true }).click();
		await expect(continuous).toBeVisible();
		await number.fill('20'); await number.press('Enter');
		await expect(continuous.locator('[data-page-number="20"] img')).toHaveJSProperty('naturalWidth', 1200);
		await expect(number).toHaveValue('20');
		await continuous.press('PageUp');
		await expect(number).toHaveValue('19');
		const stage = continuous.locator('[data-page-number="19"]');
		const width = (await stage.boundingBox())!.width;
		await continuous.press('ControlOrMeta+=');
		await expect.poll(async () => (await stage.boundingBox())!.width).toBeGreaterThan(width);
		await viewer.getByRole('button', { name: locale === 'zh-CN' ? 'PDF 评论' : 'PDF comments', exact: true }).click();
		await viewer.getByRole('textbox', { name: locale === 'en' ? 'Annotation text' : '批注内容', exact: true }).fill('Continuous review');
		await viewer.getByRole('button', { name: locale === 'en' ? 'Add note' : '添加便签', exact: true }).click();
		await expect(viewer.locator('.ash-sessions-pdf-annotation textarea')).toHaveValue('Continuous review');
		await expect(number).toHaveValue('19');
		expect(await continuous.locator('img').count()).toBeLessThan(6);
	});
}

test('PDF selection joins mixed-height glyphs and spaces while preserving lines, columns and native endpoints', async ({ page }) => {
	const stream = 'BT /F1 18 Tf 30 310 Td (ABCidef) Tj -2 Ts (.) Tj 0 Ts [( ) -725 (9)] TJ 135 0 Td (WXYZ) Tj -135 -34 Td (Second lineQ) Tj ET';
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(2, undefined, stream), contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const content = page.locator('.ash-sessions-pdf-text-content:not([inert])');
	await expect(content).toContainText('Second lineQ');
	await expect(content.locator('.ash-sessions-pdf-text-run').first()).toBeAttached();
	const selected = await content.evaluate(element => {
		const spans = Array.from(element.querySelectorAll('span'));
		const start = spans.find(span => span.textContent?.includes('A'))!.firstChild as Text;
		const end = spans.find(span => span.textContent?.includes('Q'))!.firstChild as Text;
		const selection = element.ownerDocument.getSelection()!;
		selection.setBaseAndExtent(end, end.data.indexOf('Q'), start, start.data.indexOf('A') + 1);
		return selection.toString().replace(/\s/g, '');
	});
	expect(selected).toBe('BCidef.9WXYZSecondline');
	const characters = await page.evaluate(() => window.aspdfTest.characters());
	const left = (text: string) => characters.find(character => character.text === text)!.bounds.x * 100;
	const overlay = page.locator('.ash-sessions-pdf-selection');
	await expect(overlay).toHaveAttribute('aria-hidden', 'true');
	await expect(overlay).toHaveCSS('pointer-events', 'none');
	await expect(overlay).toHaveCSS('mix-blend-mode', 'multiply');
	const bands = overlay.locator('> div');
	await expect(bands).toHaveCount(3);
	const [first, column, last] = await bands.evaluateAll(elements => elements.map(element => {
		const { left, top, width } = (element as HTMLElement).style;
		return { left: parseFloat(left), top: parseFloat(top), right: parseFloat(left) + parseFloat(width) };
	}));
	expect(first.left).toBeCloseTo(left('B'), 3);
	expect(first.right).toBeLessThan(column.left);
	expect(column.left).toBeCloseTo(left('W'), 3);
	expect(last.top).toBeGreaterThan(first.top);
	expect(last.right).toBeLessThan(left('Q'));
	await page.evaluate(() => window.aspdfTest.highContrast());
	await expect(overlay).toHaveCSS('mix-blend-mode', 'difference');
	await expect(bands).toHaveCount(3);
	await page.evaluate(() => document.getSelection()?.removeAllRanges());
	await expect(bands).toHaveCount(0);
});

test('PDF selection narrows line spacing within a column and preserves paragraph and column breaks', async ({ page }) => {
	const stream = 'BT /F1 18 Tf 24 340 Td (ABCD) Tj 0 -18 Td (vvvv) Tj 0 -18 Td (IJKL) Tj 0 -38 Td (MNOP) Tj 145 -18 Td (QRST) Tj ET';
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(2, undefined, stream), contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const content = page.locator('.ash-sessions-pdf-text-content:not([inert])');
	await expect(content).toContainText('QRST');
	await content.evaluate(element => element.ownerDocument.getSelection()!.selectAllChildren(element));
	const bands = page.locator('.ash-sessions-pdf-selection > div');
	await expect(bands).toHaveCount(5);
	const [first, second, third, paragraph, column] = await bands.evaluateAll(elements => elements.map(element => {
		const { left, right, top, bottom, height } = element.getBoundingClientRect();
		return { left, right, top, bottom, height };
	}));
	for (const gap of [second.top - first.bottom, third.top - second.bottom]) {
		expect(gap).toBeGreaterThan(0);
		expect(gap).toBeLessThan(paragraph.height * 0.1);
	}
	expect(paragraph.top - third.bottom).toBeGreaterThan(paragraph.height);
	expect(column.left).toBeGreaterThan(paragraph.right);
	expect(column.top - paragraph.bottom).toBeGreaterThan(paragraph.height * 0.2);
});

test('PDF selection covers an inline fraction and keeps an isolated formula label separate', async ({ page }) => {
	const stream = 'BT /F1 18 Tf 30 310 Td (Before) Tj /F1 10 Tf 62 4 Td (AB) Tj 0 -15 Td (CD) Tj /F1 18 Tf 20 11 Td (After) Tj '
		+ '1 0 0 1 242 310 Tm (Label) Tj ET 91 310 m 107 310 l S';
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(2, undefined, stream), contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const content = page.locator('.ash-sessions-pdf-text-content:not([inert])');
	await expect(content).toContainText('Label');
	const text = await content.evaluate(element => {
		const selection = element.ownerDocument.getSelection()!;
		selection.selectAllChildren(element);
		return selection.getRangeAt(0).toString();
	});
	expect(text.replace(/\s/g, '')).toBe('BeforeABCDAfterLabel');
	const bands = page.locator('.ash-sessions-pdf-selection > div');
	await expect(bands).toHaveCount(2);
	const [formula, label] = await bands.evaluateAll(elements => elements.map(element => {
		const { left, top, width, height } = (element as HTMLElement).style;
		return { left: parseFloat(left), top: parseFloat(top), right: parseFloat(left) + parseFloat(width), bottom: parseFloat(top) + parseFloat(height) };
	}));
	expect(formula.left).toBeLessThan(91 / 3);
	expect(formula.right).toBeGreaterThan(107 / 3);
	expect(formula.top).toBeLessThan(90 / 4);
	expect(formula.bottom).toBeGreaterThan(90 / 4);
	expect(formula.right).toBeLessThan(label.left);
});

test('PDF selection centers on visible ink when the hidden text layer is offset', async ({ page }) => {
	// The visible ink is four points above the hidden text used for selection.
	const ink = [31, 43, 55, 67, 79].map(x => `${x} 224 8 13 re`).join(' ');
	const stream = `0 g ${ink} f BT /F1 18 Tf 3 Tr 30 220 Td (ABCDE) Tj ET`;
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(2, undefined, stream), contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const content = page.locator('.ash-sessions-pdf-text-content:not([inert])');
	await expect(content).toHaveText('ABCDE');
	const textCenter = await content.evaluate(element => {
		const glyph = element.querySelector('span')!.getBoundingClientRect();
		const page = element.getBoundingClientRect();
		const selection = element.ownerDocument.getSelection()!;
		selection.selectAllChildren(element);
		return (glyph.top + glyph.height / 2 - page.top) / page.height;
	});
	const band = page.locator('.ash-sessions-pdf-selection > div');
	await expect(band).toHaveCount(1);
	const geometry = () => band.evaluate(element => {
		const { top, height, width } = (element as HTMLElement).style;
		return { center: (parseFloat(top) + parseFloat(height) / 2) / 100, width: parseFloat(width) };
	});
	const full = await geometry();
	expect(full.center).toBeCloseTo((400 - 230.5) / 400, 3);
	expect(textCenter - full.center).toBeGreaterThan(0.005);
	await content.evaluate(element => {
		const first = element.querySelector('span')!.firstChild!;
		element.ownerDocument.getSelection()!.setBaseAndExtent(first, 0, first, 1);
	});
	await expect.poll(async () => (await geometry()).width).toBeLessThan(full.width);
	expect((await geometry()).center).toBe(full.center);
});

test('PDF selection toolbar opens on release and routes localized selection actions', async ({ page, context }) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await page.goto('/pdfPreview.html?scrollMode=paged&locale=zh-CN');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	const surface = page.locator('.ash-sessions-pdf-page');
	const glyphs = surface.locator('.ash-sessions-pdf-text-content:not([inert]) > span');
	await expect(glyphs.first()).toBeVisible();
	const first = (await glyphs.first().boundingBox())!;
	const last = (await glyphs.last().boundingBox())!;
	const toolbar = page.getByRole('toolbar', { name: 'PDF 选区操作' });
	await page.mouse.move(first.x + 1, first.y + first.height / 2);
	await page.mouse.down();
	await page.mouse.move(last.x + last.width - 1, last.y + last.height / 2, { steps: 8 });
	await expect(toolbar).toBeHidden();
	await page.mouse.up();
	await expect(toolbar).toBeVisible();
	const selected = await page.evaluate(() => {
		const selection = window.getSelection()!;
		return { text: selection.toString(), top: selection.getRangeAt(0).getBoundingClientRect().top };
	});
	expect(selected.text).toContain('native review');
	expect(await page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
	const popup = (await toolbar.boundingBox())!;
	expect(popup.y + popup.height).toBeLessThan(selected.top);
	const copy = toolbar.getByRole('button', { name: '复制', exact: true });
	await surface.press('Shift+F10');
	await expect(copy).toBeFocused();
	await page.keyboard.press('Enter');
	await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(selected.text);
	await page.keyboard.press('Escape');
	await expect(toolbar).toBeHidden();
	await expect(surface).toBeFocused();
	expect(await page.evaluate(() => window.getSelection()!.toString())).toBe(selected.text);

	await surface.press('Shift+F10');
	await toolbar.getByRole('button', { name: '用 Ash 翻译', exact: true }).click();
	await expect.poll(() => page.evaluate(() => window.aspdfTest.chatDraft()))
		.toContain(`zh-CN。请将选段作为待翻译的原文，只返回译文。\n\n${selected.text}`);

	await surface.press('Shift+F10');
	await toolbar.getByRole('button', { name: '添加评论', exact: true }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('textbox').fill('复核选段');
	await dialog.getByRole('button', { name: '添加评论', exact: true }).click();
	const annotations = page.locator('.ash-sessions-pdf-annotation textarea');
	await expect(annotations).toHaveCount(1);
	await expect(annotations.first()).toHaveValue('复核选段');

	const selectPageText = () => surface.locator('.ash-sessions-pdf-text-content').evaluate(element => {
		element.ownerDocument.getSelection()!.selectAllChildren(element);
	});
	await selectPageText();
	await toolbar.getByRole('button', { name: '高亮', exact: true }).click();
	await expect(annotations).toHaveCount(2);
	await expect(annotations.last()).toHaveValue('aspdf native review');
	await page.getByRole('button', { name: '保存修改', exact: true }).click();
	await expect.poll(() => page.evaluate(() => window.aspdfTest.dirty())).toBe(false);

	await page.evaluate(() => window.aspdfTest.open(true));
	await selectPageText();
	await expect(toolbar).toBeVisible();
	await expect(copy).toBeEnabled();
	await expect(toolbar.getByRole('button', { name: '用 Ash 翻译', exact: true })).toBeEnabled();
	await expect(toolbar.getByRole('button', { name: '添加评论', exact: true })).toBeEnabled();
	await expect(toolbar.getByRole('button', { name: '高亮', exact: true })).toBeEnabled();
	await page.getByRole('button', { name: '下一页', exact: true }).click();
	await expect(toolbar).toBeHidden();
});

test('PDF selection copy joins words at soft hyphens and preserves hard hyphens and formula line breaks', async ({ page, context }) => {
	const stream = 'BT /F1 18 Tf 18 TL 30 310 Td (spin-flip calcu-) Tj T* (lated) Tj T* (dEST) Tj T* (de) Tj ET';
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(2, undefined, stream), contentType: 'application/pdf' }));
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const surface = page.locator('.ash-sessions-pdf-page');
	const content = surface.locator('.ash-sessions-pdf-text-content:not([inert])');
	await expect(content).toHaveText('spin-flip calcu\u0002lated dEST de');
	await surface.focus();
	await content.evaluate(element => element.ownerDocument.getSelection()!.selectAllChildren(element));

	const readClipboard = () => page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n'));
	const expected = 'spin-flip calculated\ndEST\nde';
	await page.getByRole('toolbar', { name: 'PDF selection actions' }).getByRole('button', { name: 'Copy', exact: true }).click();
	await expect.poll(readClipboard).toBe(expected);

	await page.evaluate(() => navigator.clipboard.writeText('clipboard before shortcut'));
	await surface.press('ControlOrMeta+c');
	await expect.poll(readClipboard).toBe(expected);
});

test('PDF scrollbar thumbs follow the native viewport independently of scroll event delivery', async ({ page }) => {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(14), contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const reader = page.locator('.ash-sessions-pdf-continuous');
	await expect(reader.locator('.ash-sessions-pdf-text-content span').first()).toBeAttached();
	await page.getByRole('button', { name: 'Fit width', exact: true }).click();
	await reader.press('Control+=');
	const viewport = reader.locator('> .ash-scrollbar-viewport');
	await expect.poll(() => viewport.evaluate(view => view.scrollWidth - view.clientWidth)).toBeGreaterThan(50);

	const samples = await viewport.evaluate(async view => {
		const horizontal = view.parentElement!.querySelector('.ash-scrollbar-track-horizontal')!;
		const vertical = view.parentElement!.querySelector('.ash-scrollbar-track-vertical')!;
		const samples: { x: number; y: number; }[] = [];
		// Withhold the DOM notification so a JS-mirrored thumb cannot catch up before measurement.
		const hold = (event: Event) => event.stopImmediatePropagation();
		view.addEventListener('scroll', hold, true);
		try {
			for (const fraction of [0.8, 0.25, 1, 0]) {
				view.scrollTo(fraction * (view.scrollWidth - view.clientWidth), fraction * (view.scrollHeight - view.clientHeight));
				await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
				const xTrack = horizontal.getBoundingClientRect();
				const yTrack = vertical.getBoundingClientRect();
				const xThumb = horizontal.firstElementChild!.getBoundingClientRect();
				const yThumb = vertical.firstElementChild!.getBoundingClientRect();
				samples.push({
					x: xThumb.left - xTrack.left - fraction * (xTrack.width - xThumb.width),
					y: yThumb.top - yTrack.top - fraction * (yTrack.height - yThumb.height),
				});
			}
		} finally { view.removeEventListener('scroll', hold, true); }
		return samples;
	});
	for (const { x, y } of samples) {
		expect(Math.abs(x)).toBeLessThan(1);
		expect(Math.abs(y)).toBeLessThan(1);
	}
});

test('PDF wheel zoom preserves neighboring rasters and text selection, including on a short return scroll', async ({ page }) => {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(60), contentType: 'application/pdf' }));
	const renders: number[] = [];
	page.on('request', request => {
		if (!request.url().endsWith('/__aspdf_rpc')) { return; }
		const rpc = request.postDataJSON();
		if (['pdf/page', 'pdf/renderPage'].includes(rpc.method)) { renders.push(rpc.params.page); }
	});
	await page.goto('/pdfPreview.html');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const reader = page.locator('.ash-sessions-pdf-continuous');
	const viewport = reader.locator('> .ash-scrollbar-viewport');
	const image = (number: number) => reader.locator(`[data-page-number="${number}"] img`);
	const number = page.locator('.ash-sessions-pdf-page-number');
	await number.fill('40'); await number.press('Enter');
	await expect(image(40)).toBeVisible();
	await expect(image(39)).toBeVisible();
	await expect(reader.locator('[data-page-number="40"] .ash-sessions-pdf-text-content:not([inert]) > span').first()).toBeAttached();
	const previous = await image(39).elementHandle();
	const previousRenders = renders.filter(number => number === 39).length;
	const zoom = await viewport.evaluate(async element => {
		const row = element.querySelector<HTMLElement>('[data-page-number="40"]')!;
		const text = row.querySelector('span')!.firstChild!;
		const selection = element.ownerDocument.getSelection()!;
		selection.setBaseAndExtent(text, 0, text, text.textContent!.length);
		const selected = selection.toString();
		const before = row.getBoundingClientRect();
		const bounds = element.getBoundingClientRect();
		const x = bounds.left + bounds.width / 2, y = bounds.top + bounds.height / 3;
		for (let frame = 0; frame < 5; frame++) {
			element.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -12, clientX: x, clientY: y, bubbles: true, cancelable: true }));
			await new Promise(resolve => requestAnimationFrame(resolve));
		}
		const after = row.getBoundingClientRect();
		return {
			grew: after.width > before.width, selected, remaining: selection.toString(),
			anchorError: Math.abs(after.y + (y - before.y) * after.height / before.height - y),
		};
	});
	expect(zoom.grew).toBe(true);
	expect(zoom.selected).not.toBe('');
	expect(zoom.remaining).toBe(zoom.selected);
	expect(await page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
	expect(zoom.anchorError).toBeLessThan(2);
	const selectedPage = reader.locator('[data-page-number="40"]');
	await expect(selectedPage.locator('.ash-sessions-pdf-selection > div')).toHaveCount(1);
	expect(await selectedPage.evaluate(element => {
		const glyph = element.querySelector('.ash-sessions-pdf-text-content > span')!.getBoundingClientRect();
		const band = element.querySelector('.ash-sessions-pdf-selection > div')!.getBoundingClientRect();
		return Math.max(Math.abs(glyph.left - band.left), Math.abs(glyph.width - band.width));
	})).toBeLessThan(5);
	// Page 39 leaves the mounted window, then comes back from the decoded-page cache.
	for (const destination of [42, 39]) {
		await viewport.evaluate((element, page) => { element.scrollTop = (page - 1) * element.scrollHeight / 60; }, destination);
		await expect(number).toHaveValue(String(destination));
		if (destination === 42) { await expect(image(39)).toHaveCount(0); }
	}
	expect(await image(39).evaluate((node, original) => node === original, previous)).toBe(true);
	expect(renders.filter(number => number === 39)).toHaveLength(previousRenders);
});

test('PDF continuous wheel zoom holds the anchor while deferring list reflow', async ({ page }) => {
	await page.goto('/pdfPreview.html?scrollMode=continuous&regions=1');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const stage = page.locator('.ash-sessions-pdf-continuous .ash-sessions-pdf-stage[data-page-number="1"]');
	await expect(stage).toBeVisible();
	const preview = await stage.evaluate(async (element: HTMLElement) => {
		const viewport = element.closest<HTMLElement>('.ash-scrollbar-viewport')!;
		const list = element.closest<HTMLElement>('.ash-list')!;
		const row = element.parentElement!;
		const before = element.getBoundingClientRect();
		const viewportBounds = viewport.getBoundingClientRect();
		const clientX = before.left + before.width / 2;
		const clientY = viewportBounds.top + viewportBounds.height * 0.54;
		const initialRowHeight = row.style.height;
		const initialListHeight = list.style.height;
		for (let index = 0; index < 5; index++) {
			viewport.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -35, clientX, clientY, bubbles: true, cancelable: true }));
			await new Promise(resolve => requestAnimationFrame(resolve));
		}
		const bounds = element.getBoundingClientRect();
		return {
			initialWidth: before.width, initialRowHeight, initialListHeight,
			rowHeight: row.style.height, listHeight: list.style.height, transform: element.style.transform,
			width: bounds.width, left: bounds.left, top: bounds.top,
			anchorError: Math.abs(bounds.top + (clientY - before.top) * bounds.height / before.height - clientY),
		};
	});
	expect(preview.transform).toContain('scale');
	expect(preview.width).toBeGreaterThan(preview.initialWidth * 1.25);
	expect(preview.rowHeight).toBe(preview.initialRowHeight);
	expect(preview.listHeight).toBe(preview.initialListHeight);
	expect(preview.anchorError).toBeLessThan(1);
	await expect.poll(() => stage.evaluate((element: HTMLElement) => element.style.transform)).toBe('');
	const committed = (await stage.boundingBox())!;
	expect(Math.abs(committed.width - preview.width)).toBeLessThan(1);
	expect(Math.abs(committed.x - preview.left)).toBeLessThan(1);
	expect(Math.abs(committed.y - preview.top)).toBeLessThan(1);
	await expect.poll(() => stage.evaluate(element => element.parentElement!.style.height)).not.toBe(preview.initialRowHeight);
});

test('PDF reuses recently visited pages across distant scrolls and releases older rasters', async ({ page }) => {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(60), contentType: 'application/pdf' }));
	const renders: number[] = [];
	page.on('request', request => {
		if (!request.url().endsWith('/__aspdf_rpc')) { return; }
		const { method, params } = request.postDataJSON();
		if (method === 'pdf/page' || method === 'pdf/renderPage') { renders.push(params.page); }
	});
	await page.goto('/pdfPreview.html');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const reader = page.locator('.ash-sessions-pdf-continuous');
	const viewport = reader.locator('> .ash-scrollbar-viewport');
	const image = (number: number) => reader.locator(`[data-page-number="${number}"] img`);
	const textLayer = reader.locator('[data-page-number="10"] .ash-sessions-pdf-text');
	const scrollTo = async (number: number) => {
		await viewport.evaluate((element, page) => { element.scrollTop = (page - 1) * element.scrollHeight / 60; }, number);
		await expect(page.locator('.ash-sessions-pdf-page-number')).toHaveValue(String(number));
		await expect(image(number)).toHaveJSProperty('complete', true);
	};
	await scrollTo(10);
	const rasterUrl = await image(10).getAttribute('src');
	if (!rasterUrl) { throw new Error('Expected a decoded PDF page'); }
	await expect(textLayer).toHaveText('aspdf native review');
	await scrollTo(12);
	await expect(textLayer).toHaveText('aspdf native review');
	await scrollTo(10);
	const requests = () => renders.filter(number => number === 10).length;
	const initialRequests = requests();
	await scrollTo(45);
	await expect(image(10)).toHaveCount(0);
	await scrollTo(10);
	await expect(image(10)).toHaveAttribute('src', rasterUrl);
	expect(requests()).toBe(initialRequests);
	await expect(textLayer).toHaveText('aspdf native review');
	const rasterAvailable = () => page.evaluate(url => fetch(url).then(response => response.ok, () => false), rasterUrl);
	// Return after full-size eviction, while page 10 is still recent enough for the preview cache.
	for (const number of [16, 22, 28, 34, 40, 46, 52, 58]) {
		await scrollTo(number);
		if (!await rasterAvailable()) { break; }
	}
	await expect.poll(rasterAvailable).toBe(false);
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	await page.route('**/__aspdf_rpc', async route => {
		const { method, params } = route.request().postDataJSON();
		if ((method === 'pdf/page' || method === 'pdf/renderPage') && params.page === 10) { await gate; }
		await route.fallback();
	});
	const preview = reader.locator('[data-page-number="10"] .ash-sessions-pdf-page-thumbnail');
	try {
		await viewport.evaluate(element => { element.scrollTop = 9 * element.scrollHeight / 60; });
		await expect(preview).toBeInViewport();
		expect(await preview.evaluate((canvas: HTMLCanvasElement) => Math.max(canvas.width, canvas.height))).toBe(320);
		await expect(image(10)).toHaveCount(0);
	} finally { release(); }
	await expect(textLayer).toHaveText('aspdf native review');
	await expect(preview).toHaveCount(0);
	expect(requests()).toBe(initialRequests + 1);
});

test('PDF remounts the same sharp crop when returning beyond the overscan rows', async ({ page }) => {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(12), contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?scrollMode=continuous&regions=1');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(async () => {
		window.aspdfTest.resize(1450, 1160);
		await window.aspdfTest.open(true);
	});
	await page.getByRole('button', { name: 'Fit width', exact: true }).click();
	const viewport = page.locator('.ash-sessions-pdf-continuous > .ash-scrollbar-viewport');
	const stride = await viewport.locator('[data-page-number="1"]').evaluate(stage => stage.parentElement!.getBoundingClientRect().height);
	await viewport.evaluate((element, top) => { element.scrollTop = top; }, stride + 24);
	const stage = viewport.locator('[data-page-number="2"]');
	await expect(page.getByRole('textbox', { name: 'Page number', exact: true })).toHaveValue('2');
	// A promoted thumbnail canvas is temporary. Track the decoded region itself.
	const crop = await stage.locator('img.ash-sessions-pdf-page-detail').first().elementHandle();
	if (!crop) { throw new Error('Expected a decoded PDF crop'); }
	await viewport.evaluate((element, top) => { element.scrollTop = top; }, 5 * stride + 24);
	await expect(stage).toHaveCount(0);
	expect(await crop.evaluate(element => element.isConnected)).toBe(false);
	await viewport.evaluate((element, top) => { element.scrollTop = top; }, stride + 24);
	await expect.poll(() => crop.evaluate(element => element.isConnected)).toBe(true);
});

test('PDF paints the destination of a cold page jump before its full page arrives', async ({ page }) => {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(60), contentType: 'application/pdf' }));
	let release!: () => void;
	const fullPage = new Promise<void>(resolve => { release = resolve; });
	await page.route('**/__aspdf_rpc', async route => {
		const { method, params } = route.request().postDataJSON();
		if (method === 'pdf/renderPage' && params.page === 25 && params.dimension === 1600 && !params.region && !params.rasterOnly) { await fullPage; }
		await route.fallback();
	});
	await page.goto('/pdfPreview.html?scrollMode=continuous&regions=1');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(async () => {
		window.aspdfTest.resize(1450, 1160);
		await window.aspdfTest.open(true);
	});
	await page.getByRole('button', { name: 'Fit width', exact: true }).click();
	const input = page.locator('.ash-sessions-pdf-page-number');
	const stage = page.locator('.ash-sessions-pdf-continuous [data-page-number="25"]');
	try {
		await input.fill('25');
		await input.press('Enter');
		await expect(stage.locator('.ash-sessions-pdf-page-thumbnail')).toBeInViewport();
		await expect(stage.locator('.ash-sessions-pdf-page-detail').first()).toBeInViewport();
		await expect(stage.locator('.ash-sessions-pdf-text-content')).toHaveCount(0);
	} finally { release(); }
	await expect(stage.locator('.ash-sessions-pdf-text-content')).toHaveText('aspdf native review');
});

test('PDF prepares adjacent page previews before a slow offscreen full-page render', async ({ page }) => {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(12), contentType: 'application/pdf' }));
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	const sharpening = page.waitForRequest(request => {
		if (!request.url().endsWith('/__aspdf_rpc')) { return false; }
		const { method, params } = request.postDataJSON();
		return method === 'pdf/page' && params.page === 2 && params.dimension === 1600;
	});
	await page.route('**/__aspdf_rpc', async route => {
		const { method, params } = route.request().postDataJSON();
		if (method === 'pdf/page' && params.page === 2 && params.dimension === 1600) { await gate; }
		await route.fallback();
	});
	const viewport = page.locator('.ash-sessions-pdf-continuous > .ash-scrollbar-viewport');
	const second = viewport.locator('[data-page-number="2"]');
	try {
		await page.goto('/pdfPreview.html?scrollMode=continuous');
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(() => window.aspdfTest.open(true));
		await sharpening;
		await expect(viewport.locator('[data-page-number="3"] .ash-sessions-pdf-page-thumbnail')).toBeAttached();
		await expect(viewport.locator('[data-page-number="1"] .ash-sessions-pdf-text-content')).toHaveText('aspdf native review');
		await viewport.evaluate(element => { element.scrollTop = element.scrollHeight / 12; });
		await expect(second.locator('.ash-sessions-pdf-page-thumbnail')).toBeInViewport();
	} finally { release(); }
	await expect(second.locator('.ash-sessions-pdf-text-content')).toHaveText('aspdf native review');
	await expect(second.locator('.ash-sessions-pdf-page-thumbnail')).toHaveCount(0);
});

for (const [scenario, title] of [
	['visible', 'PDF interrupts offscreen sharpening to show a newly visible page and keeps the interrupted preview'],
	['approaching', 'PDF interrupts offscreen sharpening before the next page enters the viewport during a fling'],
	['settled', 'PDF interrupts offscreen sharpening when scrolling settles on a page with a preview'],
] as const) {
	test(title, async ({ page }) => {
		await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(12), contentType: 'application/pdf' }));
		let sharpening: string | undefined;
		let cancelled = false;
		let release!: () => void;
		const held = new Promise<void>(resolve => { release = resolve; });
		let releaseRetry!: () => void;
		const retry = new Promise<void>(resolve => { releaseRetry = resolve; });
		const previewRequests: number[] = [];
		await page.route('**/__aspdf_rpc', async route => {
			const { method, params } = route.request().postDataJSON();
			if (method === 'pdf/renderPage' && params.rasterOnly) {
				previewRequests.push(params.page);
			} else if (method === 'pdf/renderPage' && params.page === 2 && params.dimension === 1600) {
				if (!sharpening) {
					sharpening = params.operationId;
					await held;
				} else {
					// Observe the preserved preview before a successful retry can replace it.
					await retry;
				}
			} else if (method === 'pdf/cancelRender' && params.operationId === sharpening) {
				cancelled = true;
				release();
			}
			await route.fallback();
		});
		await page.goto('/pdfPreview.html?scrollMode=continuous&regions=1');
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(() => window.aspdfTest.open(true));
		const reader = page.locator('.ash-sessions-pdf-continuous');
		try {
			await expect.poll(() => sharpening).toBeTruthy();
			if (scenario === 'approaching') {
				await expect(reader.locator('[data-page-number="4"] .ash-sessions-pdf-page-thumbnail')).toBeAttached();
				expect(previewRequests).not.toContain(5);
			}
			const landing = scenario === 'settled' ? 3 : 4;
			if (scenario === 'settled') {
				await expect(reader.locator('[data-page-number="3"] .ash-sessions-pdf-page-thumbnail')).toBeAttached();
				await reader.locator('> .ash-scrollbar-viewport').evaluate(view => { view.scrollTop = 2 * view.scrollHeight / 12; });
				await expect(reader.locator('[data-page-number="2"]')).not.toBeInViewport();
			} else {
				await scrollQuicklyToPage(page, 4, 12);
				if (scenario === 'approaching') {
					// Page 4 already has pixels. Page 5 still lies below the viewport.
					await expect(reader.locator('[data-page-number="5"]')).not.toBeInViewport();
				} else {
					// Expose the start of page 5 while page 2 is still mounted.
					await reader.locator('> .ash-scrollbar-viewport').evaluate(view => { view.scrollTop = 3.75 * view.scrollHeight / 12; });
				}
			}
			await expect.poll(() => cancelled).toBe(true);
			if (scenario !== 'settled') { await expect.poll(() => previewRequests.includes(5)).toBe(true); }
			await expect(reader.locator('[data-page-number="2"] .ash-sessions-pdf-page-thumbnail')).toBeAttached();
			await expect(reader.locator(`[data-page-number="${landing}"] .ash-sessions-pdf-text-content`)).toHaveText('aspdf native review');
		} finally { release(); releaseRetry(); }
		await scrollQuicklyToPage(page, 2, 12);
		await expect(reader.locator('[data-page-number="2"] .ash-sessions-pdf-text-content')).toHaveText('aspdf native review');
		expect(await page.evaluate(() => window.aspdfTest.errors())).toEqual([]);
	});
}

test('PDF keeps decoded pages visible during fast reversals and restores selectable text when scrolling settles', async ({ page }) => {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(12), contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?scrollMode=continuous');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const viewport = page.locator('.ash-sessions-pdf-continuous > .ash-scrollbar-viewport');
	const third = viewport.locator('[data-page-number="3"]');
	await expect(third.locator('.ash-sessions-pdf-rasters > img').first()).toBeAttached();
	await expect(third.locator('.ash-sessions-pdf-text')).toHaveCount(0);
	const moving = await viewport.evaluate(async element => {
		const third = element.querySelector<HTMLElement>('[data-page-number="3"]')!;
		const image = third.querySelector('img');
		const stride = element.scrollHeight / 12;
		const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
		element.scrollTop = 20;
		await frame();
		let builtDuringMotion = false;
		// Both visible positions keep page 3 mounted. Reversing must reuse the raster without building glyphs.
		for (let tick = 0; tick < 20; tick++) {
			element.scrollTop = stride * (tick % 2 ? 2 : 1.5);
			await frame();
			builtDuringMotion ||= !!third.querySelector('.ash-sessions-pdf-text');
		}
		return { builtDuringMotion, reusedImage: !!image?.naturalWidth && third.querySelector('img') === image };
	});
	expect(moving).toEqual({ builtDuringMotion: false, reusedImage: true });
	const text = third.locator('.ash-sessions-pdf-text-content');
	await expect(text).toHaveText('aspdf native review');
	expect(await text.evaluate(element => {
		const selection = element.ownerDocument.getSelection()!;
		selection.selectAllChildren(element);
		return selection.toString();
	})).toContain('aspdf native review');
});

for (const localRasters of [false, true]) {
	test(localRasters ? 'PDF prefetches sharp pages while the thumbnail lane is blocked'
		: 'PDF paints higher-density page previews during sustained fast scrolling', async ({ page }) => {
			await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(30), contentType: 'application/pdf' }));
			let release!: () => void;
			const blocked = new Promise<void>(resolve => { release = resolve; });
			if (localRasters) {
				await page.route('**/__aspdf_rpc', async route => {
					const { method, params } = route.request().postDataJSON();
					if (method === 'pdf/renderPage' && params.rasterOnly && params.page >= 5) { await blocked; }
					await route.fallback();
				});
			}
			await page.goto(`/pdfPreview.html?scrollMode=continuous&regions=1${localRasters ? '&localRasters=1' : ''}`);
			await page.waitForFunction(() => !!window.aspdfTest);
			await page.evaluate(async () => {
				window.aspdfTest.resize(1000, 740);
				await window.aspdfTest.open(true);
			});
			await page.getByRole('button', { name: 'Fit width', exact: true }).click();
			const viewport = page.locator('.ash-sessions-pdf-continuous > .ash-scrollbar-viewport');
			await expect(viewport.locator('[data-page-number="2"] .ash-sessions-pdf-rasters > img').first()).toBeAttached();
			const { width, height, x, y } = (await viewport.boundingBox())!;
			const stride = await viewport.locator('[data-page-number="1"]').evaluate(stage => stage.closest('.ash-sessions-pdf-page-row')!.getBoundingClientRect().height);
			const session = await page.context().newCDPSession(page);
			const ready = viewport.evaluate((element, firstPage) => new Promise<number[]>(resolve => {
				const viewportBounds = element.getBoundingClientRect();
				const pages = new Set<number>();
				let start: number | undefined;
				const sample = (time: number) => {
					start ??= time;
					for (const preview of element.querySelectorAll<HTMLCanvasElement>('.ash-sessions-pdf-page-thumbnail')) {
						const bounds = preview.getBoundingClientRect();
						if (Math.max(preview.width, preview.height) >= 512 && bounds.bottom > viewportBounds.top && bounds.top < viewportBounds.bottom) {
							const number = Number(preview.closest<HTMLElement>('[data-page-number]')!.dataset.pageNumber);
							if (number >= firstPage) { pages.add(number); }
						}
					}
					if (pages.size >= 2 || time - start > 2500) { resolve([...pages]); }
					else { requestAnimationFrame(sample); }
				};
				element.addEventListener('scroll', () => requestAnimationFrame(sample), { once: true });
			}), localRasters ? 5 : 1);
			try {
				const distance = Math.round(stride * 7);
				await session.send('Input.synthesizeScrollGesture', {
					x: Math.floor(x + width / 2), y: Math.floor(y + height / 2),
					yDistance: -distance, speed: Math.round(distance * 1.2), gestureSourceType: 'mouse', preventFling: true,
				});
				expect(await ready).toHaveLength(2);
			} finally { release(); await session.detach(); }
			await expect(viewport.locator('[data-page-number="8"] .ash-sessions-pdf-text-content')).toHaveText('aspdf native review');
		});
}

test('PDF makes a visible dense page selectable while the window has no idle callbacks', async ({ page }) => {
	const words = Array.from({ length: 28 }, () => 'Read this page').join(' ');
	const lines = Array.from({ length: 16 }, () => `(${words}) Tj 0 -8 Td`).join('\n');
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(2, undefined, `BT /F1 5 Tf 12 250 Td ${lines} ET`), contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?scrollMode=continuous');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => { window.requestIdleCallback = () => 0; });
	await page.evaluate(() => window.aspdfTest.open(true));
	const text = page.locator('[data-page-number="1"] .ash-sessions-pdf-text-content');
	await expect(text).toContainText('Read this page');
	const selected = await text.evaluate(element => {
		const selection = element.ownerDocument.getSelection()!;
		selection.selectAllChildren(element);
		return selection.toString();
	});
	expect(selected).toContain('Read this page');
});

async function scrollQuicklyToPage(page: Page, number: number, pageCount: number): Promise<void> {
	await page.locator('.ash-sessions-pdf-continuous > .ash-scrollbar-viewport').evaluate(async (element, fraction) => {
		const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
		element.scrollTop = 20;
		await frame();
		await frame();
		element.scrollTop = fraction * element.scrollHeight;
	}, (number - 1) / pageCount);
}

test('PDF can fetch the next fling preview while the browser is decoding the previous one', async ({ page }) => {
	await expectPreviewPipeline(page);
});

test('PDF keeps the preview pipeline moving when the first fling response arrives after scroll settlement', async ({ page }) => {
	let delayed = false;
	await page.route('**/__aspdf_rpc', async route => {
		const { method, params } = route.request().postDataJSON();
		if (!delayed && method === 'pdf/page' && params.page === 40 && params.dimension === 256) {
			delayed = true;
			// Model a slow thumbnail RPC that crosses the editor's 90 ms scroll-settle timer.
			await new Promise(resolve => setTimeout(resolve, 180));
		}
		await route.fallback();
	});
	await expectPreviewPipeline(page);
	expect(delayed).toBe(true);
});

async function expectPreviewPipeline(page: Page): Promise<void> {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(60), contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?scrollMode=continuous');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const viewport = page.locator('.ash-sessions-pdf-continuous > .ash-scrollbar-viewport');
	await viewport.evaluate(element => {
		const decode = HTMLImageElement.prototype.decode;
		const gate = new Promise<void>(resolve => element.addEventListener('release-previews', () => {
			HTMLImageElement.prototype.decode = decode;
			resolve();
		}, { once: true }));
		let waiting = 0;
		HTMLImageElement.prototype.decode = async function () {
			await decode.call(this);
			if (element.scrollTop > element.scrollHeight / 3 && Math.max(this.naturalWidth, this.naturalHeight) === 256) {
				element.dataset.waitingPreviews = String(++waiting);
				await gate;
			}
		};
	});
	try {
		await scrollQuicklyToPage(page, 40, 60);
		// A row may already have been cancelled by the time its browser decode
		// reaches the gate. Count arrivals, including the following preview.
		await expect.poll(async () => Number(await viewport.getAttribute('data-waiting-previews'))).toBeGreaterThanOrEqual(2);
	} finally { await viewport.dispatchEvent('release-previews'); }
	await expect(viewport.locator('[data-page-number="40"] .ash-sessions-pdf-text-content')).toHaveText('aspdf native review');
	expect(await page.evaluate(() => window.aspdfTest.errors())).toEqual([]);
}

for (const failPreview of [false, true]) {
	const title = failPreview
		? 'PDF recovers from an unavailable fast-scroll preview with the full page'
		: 'PDF shows an unseen page during a fast scroll before its full raster and selectable text are ready';
	test(title, async ({ page }) => {
		await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(60, 25), contentType: 'application/pdf' }));
		let release!: () => void;
		let previewRequests = 0;
		const gate = new Promise<void>(resolve => { release = resolve; });
		await page.route('**/__aspdf_rpc', async route => {
			const { id, method, params } = route.request().postDataJSON();
			if (['pdf/page', 'pdf/renderPage'].includes(method) && params.page === 25) {
				if (params.dimension === 256) {
					previewRequests++;
					if (failPreview) { return route.fulfill({ json: { id, error: { code: -32170, message: 'PdfNotFound', data: { kind: 'PdfNotFound' } } } }); }
				} else if (params.dimension === 1600) { await gate; }
			}
			await route.fallback();
		});
		await page.goto('/pdfPreview.html?scrollMode=continuous');
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(() => window.aspdfTest.open(true));
		const viewport = page.locator('.ash-sessions-pdf-continuous > .ash-scrollbar-viewport');
		const target = viewport.locator('[data-page-number="25"]');
		const preview = target.locator('.ash-sessions-pdf-page-thumbnail');
		try {
			await scrollQuicklyToPage(page, 25, 60);
			await expect.poll(() => previewRequests).toBe(1);
			if (!failPreview) {
				await expect(preview).toBeInViewport();
				// Only the target page is landscape. A neighboring preview must never stand in for it.
				expect(await preview.evaluate((canvas: HTMLCanvasElement) => [canvas.width, canvas.height])).toEqual([256, 128]);
			}
			await expect(target.locator('.ash-sessions-pdf-rasters > img')).toHaveCount(0);
		} finally { release(); }
		await expect(target.locator('.ash-sessions-pdf-text-content')).toHaveText('aspdf native review');
		await expect(target.locator('.ash-sessions-pdf-rasters > img').first()).toHaveJSProperty('naturalWidth', 1600);
		await expect(preview).toHaveCount(0);
		expect(previewRequests).toBe(1);
		expect(await page.evaluate(() => window.aspdfTest.errors())).toEqual([]);
	});
}

test('PDF page navigation cancels a pending fast-scroll preview of the same page', async ({ page }) => {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(60), contentType: 'application/pdf' }));
	let operation: string | undefined;
	let cancelled = false;
	let release!: () => void;
	const held = new Promise<void>(resolve => { release = resolve; });
	await page.route('**/__aspdf_rpc', async route => {
		const { method, params } = route.request().postDataJSON();
		if (method === 'pdf/renderPage' && params.page === 25 && params.dimension === 256) {
			operation = params.operationId;
			await held;
		} else if (method === 'pdf/cancelRender' && params.operationId === operation) {
			cancelled = true;
			release();
		}
		await route.fallback();
	});
	await page.goto('/pdfPreview.html?scrollMode=continuous&regions=1');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	try {
		await scrollQuicklyToPage(page, 25, 60);
		await expect.poll(() => operation).toBeTruthy();
		const input = page.locator('.ash-sessions-pdf-page-number');
		await input.fill('25');
		await input.press('Enter');
		await expect.poll(() => cancelled).toBe(true);
		await expect(page.locator('[data-page-number="25"] .ash-sessions-pdf-text-content')).toHaveText('aspdf native review');
	} finally { release(); }
});

test('PDF prioritizes the visible page after a large scroll and zooms while its raster is pending', async ({ page }) => {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(60), contentType: 'application/pdf' }));
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	const renders: number[] = [];
	await page.route('**/__aspdf_rpc', async route => {
		const { method, params } = route.request().postDataJSON();
		if (['pdf/page', 'pdf/renderPage'].includes(method) && params.page >= 40) {
			renders.push(params.page);
			await gate;
		}
		await route.fallback();
	});
	await page.goto('/pdfPreview.html');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const reader = page.locator('.ash-sessions-pdf-continuous');
	const viewport = reader.locator('> .ash-scrollbar-viewport');
	await expect(reader.locator('[data-page-number="1"] img')).toBeVisible();
	await expect(page.locator('.ash-sessions-pdf-preview')).toHaveAttribute('aria-busy', 'false');
	const stage = reader.locator('[data-page-number="45"]');
	try {
		// A discarded image can still be decoding when the reader jumps a second time.
		await viewport.evaluate(element => {
			const decode = HTMLImageElement.prototype.decode;
			HTMLImageElement.prototype.decode = function () {
				HTMLImageElement.prototype.decode = decode;
				element.setAttribute('data-test-decoding', '');
				return new Promise(resolve => element.addEventListener('finish-test-decode', () => resolve(), { once: true }));
			};
			element.scrollTop = 8 * element.scrollHeight / 60;
		});
		await expect(viewport).toHaveAttribute('data-test-decoding', '');
		await viewport.evaluate(element => { element.scrollTop = 44 * element.scrollHeight / 60; });
		await expect.poll(() => renders[0]).toBe(45);
		await expect(stage.locator('img')).toHaveCount(0);
		const before = (await stage.boundingBox())!;
		await viewport.dispatchEvent('wheel', { ctrlKey: true, deltaY: -60, clientX: before.x + before.width / 2, clientY: before.y + before.height / 2 });
		await expect.poll(async () => (await stage.boundingBox())!.width).toBeGreaterThan(before.width);
	} finally {
		release();
		await viewport.dispatchEvent('finish-test-decode');
	}
	await expect(stage.locator('img')).toBeVisible();
	await expect(page.locator('.ash-sessions-pdf-page-number')).toHaveValue('45');
});

test('PDF restores continuous mode after a pending page turn finishes', async ({ page }) => {
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	let enter!: () => void;
	let release!: () => void;
	const entered = new Promise<void>(resolve => { enter = resolve; });
	const gate = new Promise<void>(resolve => { release = resolve; });
	let held = false;
	await page.route('**/__aspdf_rpc', async route => {
		const request = route.request().postDataJSON();
		if (!held && ['pdf/page', 'pdf/renderPage'].includes(request.method) && request.params.page === 2) {
			held = true; enter(); await gate;
		}
		await route.fallback();
	});
	try {
		const number = page.locator('.ash-sessions-pdf-page-number');
		await number.fill('2'); await number.press('Enter');
		await entered;
		await page.evaluate(() => window.aspdfTest.setScrollMode('continuous'));
		await page.evaluate(() => window.aspdfTest.restoreViewState({ page: 2 }));
		release();
		await expect(page.locator('.ash-sessions-pdf-continuous')).toBeVisible();
		await expect(number).toHaveValue('2');
		await expect(page.locator('.ash-sessions-pdf-continuous [data-page-number="2"] img')).toHaveJSProperty('naturalWidth', 1200);
	} finally { release(); }
});

test('PDF defers continuous restoration until the hidden viewport is laid out', async ({ page }) => {
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	await page.evaluate(() => window.aspdfTest.resize(0, 0));
	await page.evaluate(() => window.aspdfTest.setScrollMode('continuous'));
	await page.evaluate(() => window.aspdfTest.restoreViewState({ page: 2 }));
	await expect(page.locator('.ash-sessions-pdf-continuous')).toHaveCount(0);
	await page.evaluate(() => window.aspdfTest.resize(1400, 860));
	await expect(page.locator('.ash-sessions-pdf-continuous')).toBeVisible();
	await expect(page.locator('.ash-sessions-pdf-page-number')).toHaveValue('2');
	await expect(page.locator('.ash-sessions-pdf-continuous [data-page-number="2"] img')).toHaveJSProperty('naturalWidth', 1200);
	expect(await page.evaluate(() => window.aspdfTest.errors())).toEqual([]);
});

test('A missing PDF during initial rendering stays in the reader', async ({ page }) => {
	let failFirstRender = true;
	await page.route('**/__aspdf_rpc', route => {
		const { id, method } = route.request().postDataJSON();
		if (failFirstRender && method === 'pdf/page') {
			failFirstRender = false;
			return route.fulfill({ json: { id, error: { code: -32170, message: 'PdfNotFound', data: { kind: 'PdfNotFound' } } } });
		}
		return route.fallback();
	});
	await page.goto('/pdfPreview.html?locale=zh-CN&scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	const viewer = page.getByRole('region', { name: 'PDF — review.pdf' });
	const status = viewer.getByRole('status');
	await expect(status).toHaveText('无法加载此 PDF。请重新打开文件。');
	await expect(status).toHaveCSS('clip-path', 'none');
	await expect(viewer.locator('.ash-sessions-pdf-reading-area')).not.toHaveAttribute('aria-busy', 'true');
	expect(await page.evaluate(() => window.aspdfTest.errors())).toEqual([]);

	await page.evaluate(() => window.aspdfTest.open());
	await expect(status).toHaveText('第 1 页，共 2 页');
});

test('A missing PDF during page restoration keeps the rendered page and skips notifications', async ({ page }) => {
	await page.goto('/pdfPreview.html?locale=zh-CN&scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	const viewer = page.getByRole('region', { name: 'PDF — review.pdf' });
	let requested = false;
	await page.route('**/__aspdf_rpc', route => {
		const { id, method, params } = route.request().postDataJSON();
		if (method === 'pdf/page' && params.page === 2) {
			requested = true;
			return route.fulfill({ json: { id, error: { code: -32170, message: 'PdfNotFound', data: { kind: 'PdfNotFound' } } } });
		}
		return route.fallback();
	});
	await page.evaluate(() => {
		window.aspdfTest.restoreViewState({ page: 2 });
		window.aspdfTest.resize(1400, 860);
	});
	await expect.poll(() => requested).toBe(true);
	await expect(viewer.locator('.ash-sessions-pdf-page-number')).toHaveValue('1');
	await expect(viewer.getByRole('status')).toHaveText('第 1 页，共 2 页');
	expect(await page.evaluate(() => window.aspdfTest.errors())).toEqual([]);
});

for (const mode of ['continuous', 'paged']) {
	test(`PDF page failures restore the previous view and allow retry in ${mode} mode`, async ({ page }) => {
		await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(16, 9), contentType: 'application/pdf' }));
		await page.goto(`/pdfPreview.html?locale=zh-CN&scrollMode=${mode}`);
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(() => window.aspdfTest.open());
		const viewer = page.locator('.ash-sessions-pdf-preview');
		await viewer.getByRole('button', { name: 'PDF 页面导航', exact: true }).click();
		const rail = viewer.locator('.ash-sessions-pdf-thumbnails');
		const target = rail.getByRole('option', { name: '第 9 页', exact: true });
		const revealThumbnail = async () => {
			await rail.locator('> .ash-scrollbar-viewport').evaluate(element => { element.scrollTop = 8 * 184; });
			await expect(target.locator('img')).toHaveJSProperty('naturalWidth', 256);
		};
		await revealThumbnail();
		let failNextTurn = true;
		await page.route('**/__aspdf_rpc', route => {
			const request = route.request().postDataJSON();
			if (failNextTurn && ['pdf/page', 'pdf/renderPage'].includes(request.method) && request.params.page === 9 && request.params.dimension === 1600) {
				failNextTurn = false;
				return route.fulfill({ json: { id: request.id, error: { code: -32170, message: 'PdfNotFound', data: { kind: 'PdfNotFound' } } } });
			}
			return route.fallback();
		});
		await target.click();
		await expect.poll(() => page.evaluate(() => window.aspdfTest.errors())).toEqual(['无法完成 PDF 操作：PdfNotFound']);
		await expect(viewer.locator('.ash-sessions-pdf-page-number')).toHaveValue('1');
		await expect(viewer.getByRole('alert')).toHaveCount(0);
		await expect(viewer.locator('.ash-sessions-pdf-reading-area [data-page-number="1"] .ash-sessions-pdf-rasters > img:visible').first()).toBeInViewport();
		await expect(viewer.locator('.ash-sessions-pdf-page-thumbnail')).toHaveCount(0);
		await revealThumbnail();
		await target.click();
		await expect(viewer).toHaveAttribute('aria-busy', 'false');
		await expect(viewer.getByRole('status')).toHaveText('第 9 页，共 16 页');
	});
}

test('PDF continuous mode preserves mixed page sizes and restored reading mode', async ({ page }) => {
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(3, 2), contentType: 'application/pdf' }));
	await page.setViewportSize({ width: 1440, height: 960 });
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	await page.evaluate(() => window.aspdfTest.resize(1400, 860));
	const viewer = page.locator('.ash-sessions-pdf-preview');
	const mode = viewer.getByRole('button', { name: 'Scroll mode', exact: true });
	await mode.click();
	await page.getByRole('menuitemradio', { name: 'Continuous scrolling', exact: true }).click();
	const continuous = viewer.locator('.ash-sessions-pdf-continuous');
	const number = viewer.locator('.ash-sessions-pdf-page-number');
	await number.fill('2'); await number.press('Enter');
	const landscape = continuous.locator('[data-page-number="2"]');
	await expect(landscape.locator('img')).toHaveJSProperty('naturalWidth', 1600);
	await expect.poll(async () => {
		const bounds = (await landscape.boundingBox())!;
		return bounds.width / bounds.height;
	}).toBeCloseTo(2, 2);
	await expect(viewer.getByRole('button', { name: 'Add note', exact: true })).toBeEnabled();
	await continuous.press('Control+0');
	await expect.poll(async () => (await landscape.boundingBox())!.width).toBeCloseTo(800, 1);
	for (let index = 0; index < 3; index++) { await continuous.press('Control+='); }
	const viewport = continuous.locator('> .ash-scrollbar-viewport');
	await expect.poll(() => viewport.evaluate(element => element.scrollWidth - element.clientWidth)).toBeGreaterThan(0);
	const frame = (await continuous.boundingBox())!;
	const bounds = (await landscape.boundingBox())!;
	const anchor = { x: frame.x + frame.width * 0.6, y: frame.y + Math.min(bounds.height * 0.3, frame.height * 0.3) };
	const fraction = { x: (anchor.x - bounds.x) / bounds.width, y: (anchor.y - bounds.y) / bounds.height };
	await page.mouse.move(anchor.x, anchor.y);
	await page.keyboard.down('Control');
	try { await page.mouse.wheel(0, -120); } finally { await page.keyboard.up('Control'); }
	await expect.poll(async () => (await landscape.boundingBox())!.width).toBeGreaterThan(bounds.width);
	const enlarged = (await landscape.boundingBox())!;
	expect(Math.abs(enlarged.x + enlarged.width * fraction.x - anchor.x)).toBeLessThan(2);
	expect(Math.abs(enlarged.y + enlarged.height * fraction.y - anchor.y)).toBeLessThan(2);
	const state = await page.evaluate(() => window.aspdfTest.viewState());
	expect(state).toEqual({ page: 2 });
	await page.evaluate(() => window.aspdfTest.open(true));
	await page.evaluate(state => window.aspdfTest.restoreViewState(state), state);
	await expect(continuous).toBeVisible();
	await expect(number).toHaveValue('2');
	await expect(continuous.locator('[data-page-number="2"] img')).toHaveJSProperty('naturalWidth', 1600);
});

test.describe('PDF on a HiDPI display', () => {
	test.use({ deviceScaleFactor: 2, viewport: { width: 1500, height: 1200 } });

	test('PDF prepares a display-density page before it scrolls into view and retains it with text', async ({ page }) => {
		const stream = 'q 1 0 0 rg 24 360 35 22 re f Q BT /F1 18 Tf 30 220 Td (aspdf native review) Tj ET';
		await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(6, undefined, stream), contentType: 'application/pdf' }));
		await page.goto('/pdfPreview.html?scrollMode=continuous&regions=2&localRasters=1');
		await page.waitForFunction(() => !!window.aspdfTest);
		const rasterWorker = page.waitForEvent('worker', worker => worker.url().includes('/pdfRasterWorker'));
		await page.evaluate(async () => {
			window.aspdfTest.resize(895, 730);
			await window.aspdfTest.open(true);
		});
		await page.getByRole('button', { name: 'Fit width', exact: true }).click();
		const viewport = page.locator('.ash-sessions-pdf-continuous > .ash-scrollbar-viewport');
		const second = viewport.locator('[data-page-number="2"]');
		await expect(second).not.toBeInViewport();
		await expect.poll(() => second.evaluate(stage => {
			const paper = stage.getBoundingClientRect();
			const raster = [...stage.querySelectorAll('canvas')].find(canvas =>
				canvas.width + 1 >= paper.width * devicePixelRatio && canvas.height + 1 >= paper.height * devicePixelRatio);
			if (raster) { raster.dataset.prefetched = 'true'; }
			return !!raster;
		})).toBe(true);
		await rasterWorker;
		await viewport.evaluate(element => {
			const row = element.querySelector('[data-page-number="2"]')!.closest('.ash-sessions-pdf-page-row')!;
			element.scrollTop += row.getBoundingClientRect().top - element.getBoundingClientRect().top;
		});
		await expect(second.locator('.ash-sessions-pdf-text-content')).toHaveText('aspdf native review');
		const prefetched = second.locator('canvas[data-prefetched="true"]');
		await expect(prefetched).toBeInViewport();
		const sample = await prefetched.evaluate((raster: HTMLCanvasElement) => {
			const probe = document.createElement('canvas');
			probe.width = probe.height = 1;
			const context = probe.getContext('2d')!;
			context.drawImage(raster, Math.floor(raster.width * 40 / 300), Math.floor(raster.height * 30 / 400), 1, 1, 0, 0, 1, 1);
			return Array.from(context.getImageData(0, 0, 1, 1).data);
		});
		expect(sample).toEqual([255, 0, 0, 255]);
	});

	function sharpVisiblePages(element: Element, { pages, multipleColumns }: { pages: string[]; multipleColumns?: boolean; }): boolean[] {
		const viewportBounds = element.getBoundingClientRect();
		return pages.map(number => {
			const stage = element.querySelector(`[data-page-number="${number}"]`);
			if (!stage) { return false; }
			const bounds = stage.getBoundingClientRect();
			const left = Math.max(bounds.left, viewportBounds.left);
			const right = Math.min(bounds.right, viewportBounds.right);
			const top = Math.max(bounds.top, viewportBounds.top);
			const bottom = Math.min(bounds.bottom, viewportBounds.bottom);
			const tiles = Array.from(stage.querySelectorAll<HTMLImageElement>('.ash-sessions-pdf-page-detail'));
			if (right <= left || bottom <= top || (multipleColumns && ((right - left) * window.devicePixelRatio <= 2048 || tiles.length < 2))) { return false; }
			const rects = tiles.map(tile => tile.getBoundingClientRect());
			if (!tiles.every((tile, index) => tile.naturalWidth <= 2048 && tile.naturalHeight <= 2048
				&& tile.naturalWidth + 0.5 >= rects[index].width * window.devicePixelRatio
				&& tile.naturalHeight + 0.5 >= rects[index].height * window.devicePixelRatio)) { return false; }
			// Sample from the viewport edges as well as across its interior, where tiles meet.
			for (let row = 0; row <= 8; row++) {
				for (let column = 0; column <= 8; column++) {
					const x = left + 0.5 + (right - left - 1) * column / 8;
					const y = top + 0.5 + (bottom - top - 1) * row / 8;
					if (!rects.some(rect => rect.left <= x && x <= rect.right && rect.top <= y && y <= rect.bottom)) { return false; }
				}
			}
			return true;
		});
	}

	test('PDF finishes visible detail tiles before prefetching an offscreen full page', async ({ page }) => {
		await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(6), contentType: 'application/pdf' }));
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		const isPrefetch = (payload: { method: string; params: { page?: number; dimension?: number; region?: unknown; }; }) =>
			payload.method === 'pdf/renderPage' && payload.params.page === 2 && payload.params.dimension === 1600 && !payload.params.region;
		await page.route('**/__aspdf_rpc', async route => {
			if (isPrefetch(route.request().postDataJSON())) { await gate; }
			await route.fallback();
		});
		try {
			await page.goto('/pdfPreview.html?scrollMode=continuous&regions=1');
			await page.waitForFunction(() => !!window.aspdfTest);
			const prefetch = page.waitForRequest(request => request.url().endsWith('/__aspdf_rpc') && isPrefetch(request.postDataJSON()));
			await page.evaluate(async () => {
				window.aspdfTest.resize(1450, 1160);
				await window.aspdfTest.open(true);
			});
			await prefetch;
			const viewport = page.locator('.ash-sessions-pdf-continuous > .ash-scrollbar-viewport');
			await expect(viewport.locator('[data-page-number="2"]')).not.toBeInViewport();
			await expect.poll(() => viewport.evaluate(sharpVisiblePages, { pages: ['1'] })).toEqual([true]);
		} finally { release(); }
	});

	test('Saving PDF annotations lets an in-flight detail render finish', async ({ page }) => {
		await page.goto('/pdfPreview.html?scrollMode=paged&regions=2');
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(async () => { window.aspdfTest.resize(1450, 1160); await window.aspdfTest.open(); });
		const surface = page.locator('.ash-sessions-pdf-page:visible');
		await page.getByRole('button', { name: 'Draw', exact: true }).click();
		await surface.press('Space'); await surface.press('ArrowRight'); await surface.press('Enter');
		const save = page.getByRole('button', { name: 'Save changes', exact: true });
		await expect(save).toBeEnabled();
		const cancelled: string[] = [];
		let pending: string | undefined;
		let release!: () => void;
		const held = new Promise<void>(resolve => { release = resolve; });
		await page.route('**/__aspdf_rpc', async route => {
			const { method, params } = route.request().postDataJSON();
			if (method === 'pdf/cancelRender') { cancelled.push(params.operationId); }
			if (!pending && method === 'pdf/renderPage' && params.region) {
				pending = params.operationId;
				await held;
			}
			await route.fallback();
		});
		try {
			await page.getByRole('button', { name: 'Fit width', exact: true }).click();
			await expect.poll(() => pending).toBeTruthy();
			await save.click();
		} finally { release(); }
		await expect.poll(() => page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
		await expect(surface.locator('.ash-sessions-pdf-page-detail').first()).toBeVisible();
		expect(cancelled).not.toContain(pending);
	});

	for (const mode of ['paged', 'continuous'] as const) {
		test(`Erasing, undo and redo keep nearby HiDPI text sharp in ${mode} mode`, async ({ page }) => {
			const stream = 'BT /F1 13 Tf 30 326 Td (Marked text) Tj 0 -20 Td (Keep this line sharp) Tj ET';
			const highlight = '<< /Type /Annot /Subtype /Highlight /Rect [30 323 107 338] /QuadPoints [30 338 107 338 30 323 107 323] /C [1 0.85 0.3] >>';
			await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(2, undefined, stream, [highlight]), contentType: 'application/pdf' }));
			await page.goto(`/pdfPreview.html?scrollMode=${mode}&regions=2`);
			await page.waitForFunction(() => !!window.aspdfTest);
			await page.evaluate(async () => { window.aspdfTest.resize(1450, 1160); await window.aspdfTest.open(); });
			await page.getByRole('button', { name: 'Fit width', exact: true }).click();
			const stage = page.locator('[data-page-number="1"]:visible').last();
			await page.getByRole('button', { name: 'Erase highlights and drawings', exact: true }).click();
			const target = stage.getByRole('button', { name: 'Erase highlight', exact: true });
			await target.hover();
			const mark = (await target.boundingBox())!;
			const paper = (await stage.boundingBox())!;
			const line = {
				x: paper.x + paper.width * 28 / 300, y: paper.y + paper.height * 81 / 400,
				width: paper.width * 117 / 300, height: paper.height * 17 / 400
			};
			// Finish the initial fit-width tiles before attributing region requests to the edit.
			const viewport = page.locator('.ash-sessions-pdf-page:visible > .ash-scrollbar-viewport');
			await expect.poll(() => viewport.evaluate(sharpVisiblePages, { pages: ['1'], multipleColumns: true })).toEqual([true]);
			const originalText = await page.screenshot({ clip: line });
			const originalMark = await page.screenshot({ clip: mark });

			const regions: { width: number; height: number; }[] = [];
			let release!: () => void;
			const held = new Promise<void>(resolve => { release = resolve; });
			let editing = false;
			await page.route('**/__aspdf_rpc', async route => {
				const { method, params } = route.request().postDataJSON();
				if (method === 'pdf/page' && params.edit) { editing = true; }
				if (editing && method === 'pdf/renderPage' && params.region) {
					regions.push(params.region);
					await held;
				}
				await route.fallback();
			});
			try {
				await target.click();
				await expect.poll(() => regions.length).toBeGreaterThan(0);
				expect((await page.screenshot({ clip: line })).equals(originalText)).toBe(true);
				expect((await page.screenshot({ clip: mark })).equals(originalMark)).toBe(true);
			} finally { release(); }
			await expect(target).toHaveCount(0);
			expect((await page.screenshot({ clip: line })).equals(originalText)).toBe(true);
			expect((await page.screenshot({ clip: mark })).equals(originalMark)).toBe(false);
			const erasedMark = await page.screenshot({ clip: mark });
			const fullRenders: string[] = [];
			page.on('request', request => {
				if (!request.url().endsWith('/__aspdf_rpc')) { return; }
				const { method, params } = request.postDataJSON();
				if ((method === 'pdf/page' && !params.clipToEdit && !params.historyRaster) || (method === 'pdf/renderPage' && !params.region)) { fullRenders.push(method); }
			});
			const surface = page.locator('.ash-sessions-pdf-page:visible');
			for (const [key, count, pixels] of [['ControlOrMeta+z', 1, originalMark], ['ControlOrMeta+Shift+z', 0, erasedMark]] as const) {
				await surface.press(key);
				await expect(target).toHaveCount(count);
				expect((await page.screenshot({ clip: line })).equals(originalText)).toBe(true);
				expect((await page.screenshot({ clip: mark })).equals(pixels)).toBe(true);
				expect(fullRenders).toEqual([]);
			}
			expect(regions.every(region => region.width < 1300 && region.height < 350)).toBe(true);
			const beforeSave = regions.length;
			if (mode === 'continuous') { await surface.press('ControlOrMeta+s'); }
			else { await page.getByRole('button', { name: 'Save changes', exact: true }).click(); }
			await expect.poll(() => page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
			expect((await page.screenshot({ clip: line })).equals(originalText)).toBe(true);
			expect((await page.screenshot({ clip: mark })).equals(erasedMark)).toBe(true);
			expect(fullRenders).toEqual([]);
			expect(regions).toHaveLength(beforeSave);
		});
	}

	for (const mode of ['paged', 'continuous'] as const) {
		test(`PDF sharpens the full visible area in ${mode} fit-width mode`, async ({ page }) => {
			await page.goto(`/pdfPreview.html?scrollMode=${mode}&regions=1`);
			await page.waitForFunction(() => !!window.aspdfTest);
			await page.evaluate(async () => {
				window.aspdfTest.resize(1450, 1160);
				await window.aspdfTest.open(true);
			});
			const viewer = page.locator('.ash-sessions-pdf-preview');
			const viewport = viewer.locator('.ash-sessions-pdf-page:visible > .ash-scrollbar-viewport');
			await viewer.getByRole('button', { name: 'Fit width', exact: true }).click();
			if (mode === 'continuous') {
				await viewport.evaluate(element => { element.scrollTop = element.clientHeight; });
			}
			const pages = mode === 'continuous' ? ['1', '2'] : ['1'];
			await expect.poll(() => viewport.evaluate(sharpVisiblePages, { pages, multipleColumns: true })).toEqual(pages.map(() => true));
		});
	}

	test('PDF shows the landing crop at display density while the whole page is pending', async ({ page }) => {
		await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(12), contentType: 'application/pdf' }));
		const landing = '4';
		let release!: () => void;
		const held = new Promise<void>(resolve => { release = resolve; });
		let releaseDetails!: () => void;
		const heldDetails = new Promise<void>(resolve => { releaseDetails = resolve; });
		let wholePageRequested = false;
		await page.route('**/__aspdf_rpc', async route => {
			const { method, params } = route.request().postDataJSON();
			if (method === 'pdf/renderPage' && String(params.page) === landing) {
				if (params.region) {
					if (wholePageRequested) { await heldDetails; }
				} else if (params.dimension === 1600 && !params.rasterOnly) {
					wholePageRequested = true;
					await held;
				}
			}
			await route.fallback();
		});
		try {
			await page.goto('/pdfPreview.html?scrollMode=continuous&regions=1');
			await page.waitForFunction(() => !!window.aspdfTest);
			await page.evaluate(async () => {
				window.aspdfTest.resize(970, 740);
				await window.aspdfTest.open(true);
			});
			const viewport = page.locator('.ash-sessions-pdf-continuous > .ash-scrollbar-viewport');
			await page.getByRole('button', { name: 'Fit width', exact: true }).click();
			const bounds = (await viewport.boundingBox())!;
			const stride = await viewport.locator('[data-page-number="1"]').evaluate(stage => stage.closest('.ash-sessions-pdf-page-row')!.getBoundingClientRect().height);
			const session = await page.context().newCDPSession(page);
			try {
				await session.send('Input.synthesizeScrollGesture', {
					x: Math.floor(bounds.x + bounds.width / 2), y: Math.floor(bounds.y + bounds.height / 2),
					yDistance: -Math.round(stride * 3 + 40), speed: Math.round(stride * 5), gestureSourceType: 'mouse', preventFling: true,
				});
			} finally { await session.detach(); }
			const stage = viewport.locator(`[data-page-number="${landing}"]`);
			const detail = stage.locator('.ash-sessions-pdf-page-detail');
			await expect.poll(() => wholePageRequested).toBe(true);
			await expect(detail.first()).toBeInViewport();
			const crops = await detail.evaluateAll(elements => elements.map(element => {
				const image = element as HTMLImageElement;
				const bounds = image.getBoundingClientRect();
				return {
					src: image.src, sharp: image.naturalWidth + 1 >= bounds.width * devicePixelRatio
						&& image.naturalHeight + 1 >= bounds.height * devicePixelRatio
				};
			}));
			expect(crops.every(crop => crop.sharp)).toBe(true);
			await expect(stage.locator('.ash-sessions-pdf-rasters > img:not(.ash-sessions-pdf-page-detail)')).toHaveCount(0);
			release();
			await expect(stage.locator('.ash-sessions-pdf-text-content')).toHaveText('aspdf native review');
			expect(await detail.evaluateAll(elements => elements.map(element => (element as HTMLImageElement).src))).toEqual(crops.map(crop => crop.src));
			releaseDetails();
			await expect.poll(() => viewport.evaluate(sharpVisiblePages, { pages: [landing] })).toEqual([true]);
		} finally {
			release();
			releaseDetails();
		}
	});

	test('PDF switches zoom-in tiles across both visible pages in one frame', async ({ page }) => {
		await page.goto('/pdfPreview.html?scrollMode=continuous&regions=1');
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(async () => {
			window.aspdfTest.resize(1450, 1160);
			await window.aspdfTest.open(true);
		});
		const viewer = page.locator('.ash-sessions-pdf-preview');
		const viewport = viewer.locator('.ash-sessions-pdf-continuous > .ash-scrollbar-viewport');
		await viewport.evaluate(element => {
			const first = element.querySelector('[data-page-number="1"]')!;
			element.scrollTop += first.getBoundingClientRect().bottom - element.getBoundingClientRect().top - element.clientHeight / 2;
		});
		// Start counting new tiles after both fitted pages finish painting at the old scale.
		await expect.poll(() => viewport.evaluate(sharpVisiblePages, { pages: ['1', '2'] })).toEqual([true, true]);

		let requests = 0;
		let release!: () => void;
		const held = new Promise<void>(resolve => { release = resolve; });
		await page.route('**/__aspdf_rpc', async route => {
			const { method, params } = route.request().postDataJSON();
			if (method === 'pdf/renderPage' && params.region && ++requests === 2) { await held; }
			await route.fallback();
		});
		const frames = await viewport.evaluateHandle(element => {
			const selector = '.ash-sessions-pdf-page-detail';
			const previous = new Set(element.querySelectorAll(selector));
			const counts: number[][] = [];
			let frame = 0;
			const sample = (): void => {
				counts.push(['1', '2'].map(number => Array.from(element.querySelectorAll(`[data-page-number="${number}"] ${selector}`))
					.filter(tile => !previous.has(tile)).length));
				frame = requestAnimationFrame(sample);
			};
			sample();
			return { counts, stop: () => cancelAnimationFrame(frame) };
		});
		try {
			await viewer.getByRole('button', { name: 'Fit width', exact: true }).click();
			await expect.poll(() => requests).toBe(2);
			// The first tile is decoded while the next request is held. Both
			// pages must keep their old pixels through the intervening paints.
			await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
			expect(await frames.evaluate(({ counts }) => counts.every(row => row.every(count => count === 0)))).toBe(true);
			release();
			await expect.poll(() => frames.evaluate(({ counts }) => counts.at(-1)!.every(count => count >= 2))).toBe(true);
			const presented = await frames.evaluate(({ counts }) => counts.filter(row => row.some(count => count !== 0)));
			expect(presented.every(row => row[0] === presented[0][0] && row[1] === presented[0][1])).toBe(true);
		} finally {
			release();
			await frames.evaluate(state => state.stop());
			await frames.dispose();
		}
	});

	test('PDF keeps large-page tiles at display density beyond the legacy raster coordinate limit', async ({ page }) => {
		const requests: { dimension: number; region: { x: number; y: number; width: number; height: number; }; }[] = [];
		await page.route('**/__aspdf_bytes', route => route.fulfill({ body: pdf(1, undefined, '0 g 20 20 2960 3960 re f', [], false, '3000 4000'), contentType: 'application/pdf' }));
		await page.route('**/__aspdf_rpc', async route => {
			const { method, params } = route.request().postDataJSON();
			if (method === 'pdf/renderPage' && params.region) { requests.push(params); }
			await route.fallback();
		});
		await page.goto('/pdfPreview.html?scrollMode=paged&regions=2');
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(() => window.aspdfTest.open(true));
		const reader = page.locator('.ash-sessions-pdf-page');
		const viewport = reader.locator('> .ash-scrollbar-viewport');
		for (let index = 0; index < 12; index++) {
			await reader.dispatchEvent('wheel', { ctrlKey: true, deltaY: -10000, clientX: 250, clientY: 220 });
		}
		await expect.poll(() => reader.locator('.ash-sessions-pdf-stage').evaluate(element => element.getBoundingClientRect().height)).toBeGreaterThan(40_000);
		await viewport.evaluate(element => { element.scrollTo(element.scrollWidth, element.scrollHeight); });
		await expect.poll(() => requests.some(({ dimension, region }) => dimension >= 80_000 && region.x > 32_767 && region.y > 32_767)).toBe(true);
		await expect.poll(() => viewport.evaluate(element => {
			const frame = element.getBoundingClientRect();
			const stage = element.querySelector('.ash-sessions-pdf-stage')!.getBoundingClientRect();
			const x = Math.min(frame.right, stage.right) - 8;
			const y = Math.min(frame.bottom, stage.bottom) - 8;
			return Array.from(element.querySelectorAll<HTMLImageElement>('.ash-sessions-pdf-page-detail')).some(tile => {
				const bounds = tile.getBoundingClientRect();
				return bounds.left <= x && x < bounds.right && bounds.top <= y && y < bounds.bottom
					&& tile.naturalWidth <= 2048 && tile.naturalHeight <= 2048
					&& tile.naturalWidth >= bounds.width * devicePixelRatio && tile.naturalHeight >= bounds.height * devicePixelRatio;
			});
		})).toBe(true);
	});
});

test('PDF cancels ongoing detail when a continuous scroll accelerates while the page is still visible', async ({ page }) => {
	let operation: string | undefined;
	let cancelled = false;
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	await page.route('**/__aspdf_rpc', async route => {
		const { method, params } = route.request().postDataJSON();
		if (method === 'pdf/renderPage' && params.region && !operation) {
			operation = params.operationId;
			await gate;
		} else if (method === 'pdf/cancelRender' && params.operationId === operation) {
			cancelled = true;
		}
		await route.fallback();
	});
	await page.goto('/pdfPreview.html?scrollMode=continuous&regions=1');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const reader = page.locator('.ash-sessions-pdf-continuous');
	const viewport = reader.locator('> .ash-scrollbar-viewport');
	try {
		await reader.evaluate(element => {
			for (let i = 0; i < 8; i++) {
				element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, key: '=' }));
			}
			element.querySelector(':scope > .ash-scrollbar-viewport')!.scrollTo(0, 0);
		});
		await expect.poll(() => operation).toBeTruthy();
		await viewport.evaluate(async element => {
			element.scrollTop = 4;
			await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
			element.scrollTop = 120;
		});
		await expect(reader.locator('[data-page-number="1"]')).toBeInViewport();
		await expect.poll(() => cancelled).toBe(true);
	} finally { release(); }
	await expect(reader.locator('[data-page-number="1"] .ash-sessions-pdf-page-detail').first()).toBeVisible();
});

test('PDF clips high zoom refinement to the viewport and cancels stale detail on scroll', async ({ page }) => {
	const regions: { operationId: string; dimension: number; region: { y: number; width: number; height: number; }; }[] = [];
	const cancelled: string[] = [];
	let release!: () => void;
	const held = new Promise<void>(resolve => { release = resolve; });
	await page.route('**/__aspdf_rpc', async route => {
		const { method, params } = route.request().postDataJSON();
		if (method === 'pdf/renderPage' && params.region) {
			regions.push(params);
			if (regions.length === 1) { await held; }
		} else if (method === 'pdf/cancelRender') { cancelled.push(params.operationId); }
		await route.fallback();
	});
	await page.goto('/pdfPreview.html?scrollMode=paged&regions=1');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const reader = page.locator('.ash-sessions-pdf-page');
	const viewport = reader.locator('> .ash-scrollbar-viewport');
	const stage = reader.locator('.ash-sessions-pdf-stage');
	const base = stage.locator('.ash-sessions-pdf-rasters > img').first();
	const details = stage.locator('.ash-sessions-pdf-page-detail');
	const topLeft = stage.locator('.ash-sessions-pdf-page-detail[style*="top: 0%"][style*="left: 0%"]');
	const rasterUrl = await base.getAttribute('src');
	try {
		await reader.evaluate(element => {
			for (let index = 0; index < 20; index++) {
				element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, key: '=' }));
			}
			element.querySelector(':scope > .ash-scrollbar-viewport')!.scrollTo(0, 0);
		});
		await expect.poll(() => regions.length).toBe(1);
		await expect(details).toHaveCount(0);
		await expect(base).toHaveAttribute('src', rasterUrl!);
		await viewport.evaluate(async element => {
			element.scrollLeft -= 4;
			element.scrollTop += 4;
			await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
		});
		expect(cancelled).not.toContain(regions[0].operationId);
		await viewport.evaluate(element => { element.scrollTop = element.scrollHeight - element.clientHeight; });
		await expect.poll(() => cancelled).toContain(regions[0].operationId);
	} finally { release(); }
	await expect.poll(() => regions.length).toBeGreaterThanOrEqual(2);
	const latest = regions.at(-1)!;
	expect(latest.region.y).toBeGreaterThan(regions[0].region.y);
	expect(latest.region.height).toBeLessThan(latest.dimension);
	await expect.poll(() => details.evaluateAll(images => images.map(image => {
		const { naturalWidth, naturalHeight } = image as HTMLImageElement;
		return [naturalWidth, naturalHeight];
	}))).toContainEqual([latest.region.width, latest.region.height]);
	await expect(base).toHaveAttribute('src', rasterUrl!);
	await expect(stage.locator('.ash-sessions-pdf-text-content:not([inert])')).toContainText('aspdf native review');
	await viewport.evaluate(element => { element.scrollTop = 0; element.scrollLeft = 0; });
	await expect(topLeft).toBeVisible();
	const topSrc = await topLeft.getAttribute('src');
	const regionCount = regions.length;
	await page.setViewportSize({ width: 1200, height: 2500 });
	await page.evaluate(() => window.aspdfTest.resize(1140, 2440));
	await expect.poll(() => regions.slice(regionCount).some(request => request.region.y > 0)).toBe(true);
	await expect(topLeft).toHaveAttribute('src', topSrc!);
	await expect(base).toHaveAttribute('src', rasterUrl!);
	await reader.press('Control+0');
	await expect(details).toHaveCount(0);
});

test('PDF follows the scale and anchor of a Chromium touchpad pinch', async ({ page }) => {
	await page.goto('/pdfPreview.html?scrollMode=paged&regions=1');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const reader = page.locator('.ash-sessions-pdf-page');
	const viewport = reader.locator('> .ash-scrollbar-viewport');
	const stage = reader.locator('.ash-sessions-pdf-stage');
	for (let index = 0; index < 5; index++) { await reader.press('Control+='); }
	const before = (await stage.boundingBox())!;
	const bounds = (await viewport.boundingBox())!;
	const anchor = { x: bounds.x + bounds.width * 0.5, y: bounds.y + bounds.height * 0.43 };
	const fraction = { x: (anchor.x - before.x) / before.width, y: (anchor.y - before.y) / before.height };
	const hostScale = await page.evaluate(() => visualViewport!.scale);
	const cdp = await page.context().newCDPSession(page);
	try {
		await cdp.send('Input.synthesizePinchGesture', { ...anchor, scaleFactor: 2, relativeSpeed: 800, gestureSourceType: 'mouse' });
		await expect.poll(async () => (await stage.boundingBox())!.width / before.width).toBeCloseTo(2, 1);
		const after = (await stage.boundingBox())!;
		expect(Math.abs(after.x + after.width * fraction.x - anchor.x)).toBeLessThan(2);
		expect(Math.abs(after.y + after.height * fraction.y - anchor.y)).toBeLessThan(2);
		expect(await page.evaluate(() => visualViewport!.scale)).toBe(hostScale);
	} finally {
		await cdp.detach();
	}
});

test('PDF zooms with small continuous wheel deltas when the modifier starts the gesture', async ({ page }) => {
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const reader = page.locator('.ash-sessions-pdf-page');
	const stage = reader.locator('.ash-sessions-pdf-stage');
	await reader.press('Control+0');
	const before = (await stage.boundingBox())!;
	const anchor = { x: before.x + before.width / 2, y: before.y + 100 };
	const cdp = await page.context().newCDPSession(page);
	const start = Date.now() / 1000;
	const wheel = (milliseconds: number, modifiers: number) => cdp.send('Input.dispatchMouseEvent', {
		type: 'mouseWheel', ...anchor, deltaX: 0, deltaY: -5, timestamp: start + milliseconds / 1000, modifiers,
	});
	try {
		await wheel(0, 0);
		await page.keyboard.down('Control');
		await wheel(10, 2);
		await reader.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
		expect((await stage.boundingBox())!.width).toBeCloseTo(before.width, 1);
		await wheel(100, 2);
		await expect.poll(async () => (await stage.boundingBox())!.width / before.width).toBeCloseTo(Math.exp(0.05), 3);
	} finally {
		await page.keyboard.up('Control');
		await cdp.detach();
	}
});

for (const input of ['pinch', 'Control+wheel']) {
	test(`PDF requests the next ${input} raster while the previous raster decodes`, async ({ page }) => {
		let regions = 0;
		await page.route('**/__aspdf_rpc', async route => {
			const { method, params } = route.request().postDataJSON();
			if (method === 'pdf/renderPage' && params.region) { regions++; }
			await route.fallback();
		});
		await page.goto('/pdfPreview.html?scrollMode=continuous&regions=1');
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(() => window.aspdfTest.open(true));
		const stage = page.locator('.ash-sessions-pdf-continuous .ash-sessions-pdf-stage[data-page-number="1"]');
		await stage.evaluate(element => {
			const decode = HTMLImageElement.prototype.decode;
			const pause = new Promise<void>(resolve => {
				element.addEventListener('test-resume-decode', () => {
					HTMLImageElement.prototype.decode = decode;
					resolve();
				}, { once: true });
			});
			HTMLImageElement.prototype.decode = function () {
				HTMLImageElement.prototype.decode = decode;
				element.setAttribute('data-test-decode-paused', '');
				return pause.then(() => decode.call(this));
			};
		});
		const before = (await stage.boundingBox())!;
		const anchor = { x: before.x + before.width / 2, y: before.y + before.height / 2 };
		const cdp = input === 'pinch' ? await page.context().newCDPSession(page) : undefined;
		const zoom = async (): Promise<void> => {
			if (cdp) {
				await cdp.send('Input.synthesizePinchGesture', { ...anchor, scaleFactor: 3, relativeSpeed: 400, gestureSourceType: 'mouse' });
				return;
			}
			await page.mouse.move(anchor.x, anchor.y);
			await page.keyboard.down('Control');
			try {
				for (let index = 0; index < 5; index++) {
					await page.mouse.wheel(0, -120);
				}
			} finally {
				await page.keyboard.up('Control');
			}
		};
		try {
			await Promise.all([
				zoom(),
				expect(stage).toHaveAttribute('data-test-decode-paused', ''),
				expect.poll(() => regions).toBeGreaterThanOrEqual(2),
			]);
			const expectedScale = input === 'pinch' ? 3 : Math.exp(5 * 120 * 0.002);
			await expect.poll(async () => (await stage.boundingBox())!.width / before.width).toBeCloseTo(expectedScale, 1);
		} finally {
			await stage.dispatchEvent('test-resume-decode');
			await cdp?.detach();
		}
	});
}

test('PDF reuses a wider raster during a pinch out before new rendering finishes', async ({ page }) => {
	let shrinking = false;
	let release!: () => void;
	const held = new Promise<void>(resolve => { release = resolve; });
	await page.route('**/__aspdf_rpc', async route => {
		const { method, params } = route.request().postDataJSON();
		if (shrinking && method === 'pdf/renderPage' && params.region) { await held; }
		await route.fallback();
	});
	await page.goto('/pdfPreview.html?scrollMode=paged&regions=1');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const reader = page.locator('.ash-sessions-pdf-page');
	const details = reader.locator('.ash-sessions-pdf-page-detail');
	for (let index = 0; index < 7; index++) { await reader.press('Control+='); }
	await expect(details.first()).toBeVisible();
	const source = (await details.first().getAttribute('src'))!;
	const previous = details.locator(`xpath=self::img[@src="${source}"]`);
	for (let index = 0; index < 3; index++) { await reader.press('Control+='); }
	await expect(previous).toHaveCount(0);
	await expect(details.first()).toBeVisible();
	const bounds = (await reader.locator('> .ash-scrollbar-viewport').boundingBox())!;
	const cdp = await page.context().newCDPSession(page);
	try {
		shrinking = true;
		await Promise.all([
			cdp.send('Input.synthesizePinchGesture', {
				x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2,
				scaleFactor: 0.58, relativeSpeed: 1100, gestureSourceType: 'mouse',
			}),
			expect(previous).toBeVisible(),
		]);
	} finally {
		release();
		await cdp.detach();
	}
});

test('PDF sharpens across the viewport before a sustained wheel zoom ends', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 1000 });
	await page.goto('/pdfPreview.html?scrollMode=paged&regions=1');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(async () => {
		await window.aspdfTest.open(true);
		window.aspdfTest.resize(1220, 940);
	});
	const viewport = page.locator('.ash-sessions-pdf-page > .ash-scrollbar-viewport');
	const sharpWhileZooming = await viewport.evaluate(element => new Promise<boolean>(resolve => {
		const stage = element.querySelector('.ash-sessions-pdf-stage')!;
		const viewport = element.getBoundingClientRect();
		const initial = stage.getBoundingClientRect();
		const clientX = initial.left + initial.width * 0.4;
		const clientY = initial.top + initial.height * 0.45;
		let ticks = 0;
		const timer = setInterval(() => {
			element.dispatchEvent(new WheelEvent('wheel', {
				bubbles: true, cancelable: true, ctrlKey: true, deltaY: -64,
				clientX, clientY,
			}));
			const page = stage.getBoundingClientRect();
			const left = Math.max(page.left, viewport.left);
			const top = Math.max(page.top, viewport.top);
			const right = Math.min(page.right, viewport.right);
			const bottom = Math.min(page.bottom, viewport.bottom);
			const tiles = Array.from(stage.querySelectorAll<HTMLImageElement>('.ash-sessions-pdf-page-detail'), image => {
				const bounds = image.getBoundingClientRect();
				return { bounds, sharp: image.naturalWidth + 0.5 >= bounds.width * devicePixelRatio && image.naturalHeight + 0.5 >= bounds.height * devicePixelRatio };
			}).reverse();
			const covered = page.width > viewport.width && page.height > viewport.height && [0.05, 0.5, 0.95].every(column => {
				return [0.05, 0.5, 0.95].every(row => {
					const x = left + (right - left) * column;
					const y = top + (bottom - top) * row;
					return tiles.find(({ bounds }) => bounds.left <= x && x <= bounds.right && bounds.top <= y && y <= bounds.bottom)?.sharp;
				});
			});
			if (covered || ++ticks === 18) {
				clearInterval(timer);
				resolve(covered);
			}
		}, 42);
	}));
	expect(sharpWhileZooming).toBe(true);
});

test('PDF keeps the visible raster until the zoomed tile is ready', async ({ page }) => {
	let previousDimension = 0;
	let waiting = false;
	let release!: () => void;
	const held = new Promise<void>(resolve => { release = resolve; });
	await page.route('**/__aspdf_rpc', async route => {
		const { method, params } = route.request().postDataJSON();
		if (method === 'pdf/renderPage' && params.region) {
			if (previousDimension && params.dimension > previousDimension) {
				waiting = true;
				await held;
			}
		}
		await route.fallback();
	});
	await page.goto('/pdfPreview.html?scrollMode=paged&regions=1');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const reader = page.locator('.ash-sessions-pdf-page');
	const stage = reader.locator('.ash-sessions-pdf-stage');
	await reader.evaluate(element => {
		for (let step = 0; step < 8; step++) {
			element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, key: '=' }));
		}
	});
	const details = stage.locator('.ash-sessions-pdf-page-detail');
	await expect(details.first()).toBeVisible();
	const original = await details.first().getAttribute('src');
	previousDimension = await stage.evaluate(element => Math.ceil(element.getBoundingClientRect().height * devicePixelRatio / 256) * 256);
	try {
		await reader.press('Control+=');
		await expect.poll(() => waiting).toBe(true);
		await expect(details.locator(`xpath=self::img[@src="${original}"]`)).toBeAttached();
	} finally { release(); }
	await expect(details.locator(`xpath=self::img[@src="${original}"]`)).toHaveCount(0);
	await expect(details.first()).toBeVisible();
});

test('PDF paints newly visible detail during sustained scrolling and reuses the overlapping tile', async ({ page }) => {
	await page.goto('/pdfPreview.html?scrollMode=paged&regions=1');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open(true));
	const reader = page.locator('.ash-sessions-pdf-page');
	const viewport = reader.locator('> .ash-scrollbar-viewport');
	await reader.evaluate(element => {
		for (let index = 0; index < 20; index++) {
			element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, key: '=' }));
		}
	});
	await viewport.evaluate(element => { element.scrollTo(0, 0); });
	const topTile = viewport.locator('.ash-sessions-pdf-page-detail[style*="top: 0%"][style*="left: 0%"]');
	await expect(topTile).toBeVisible();
	const outcome = await viewport.evaluate(async element => {
		const tiles = () => Array.from(element.querySelectorAll<HTMLImageElement>('.ash-sessions-pdf-page-detail'));
		const initial = tiles().find(tile => tile.style.top === '0%' && tile.style.left === '0%')!;
		element.scrollTop += initial.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom - 30;
		const start = element.scrollTop;
		// Each tick is well within the zoom debounce, while the same first tile stays visible.
		return new Promise<{ readonly paintedWhileScrolling: boolean; readonly keptTile: boolean; readonly moved: boolean; }>(resolve => {
			let ticks = 0;
			const timer = setInterval(() => {
				element.scrollTop += 8;
				const paintedWhileScrolling = tiles().some(tile => tile.style.top !== '0%');
				if (paintedWhileScrolling || ++ticks === 48) {
					clearInterval(timer);
					resolve({ paintedWhileScrolling, keptTile: initial.isConnected, moved: element.scrollTop > start });
				}
			}, 24);
		});
	});
	expect(outcome).toEqual({ paintedWhileScrolling: true, keptTile: true, moved: true });
});

for (const modifier of ['Control', 'Meta'] as const) {
	test(`PDF ${modifier}+wheel zooms at the pointer without zooming the host`, async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 960 });
		await page.goto('/pdfPreview.html?scrollMode=paged');
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(() => window.aspdfTest.open(true));
		await page.evaluate(() => window.aspdfTest.resize(1400, 860));
		const viewer = page.locator('.ash-sessions-pdf-preview');
		const reader = viewer.locator('.ash-sessions-pdf-page');
		const viewport = reader.locator('> .ash-scrollbar-viewport');
		const stage = viewer.locator('.ash-sessions-pdf-stage');
		const fitWidth = () => viewer.getByRole('button', { name: 'Fit width', exact: true });
		const fitPage = () => viewer.getByRole('button', { name: 'Fit page', exact: true });
		await fitWidth().click();
		const frame = (await viewport.boundingBox())!;
		const before = (await stage.boundingBox())!;
		const anchor = { x: frame.x + frame.width * 0.6, y: frame.y + frame.height * 0.3 };
		const point = { x: (anchor.x - before.x) / before.width, y: (anchor.y - before.y) / before.height };
		const hostScale = await page.evaluate(() => window.devicePixelRatio);
		const controlsHeight = (await viewer.locator('.ash-sessions-pdf-controls').boundingBox())!.height;
		await page.mouse.move(anchor.x, anchor.y);
		await page.keyboard.down(modifier);
		try { await page.mouse.wheel(0, -120); } finally { await page.keyboard.up(modifier); }
		await expect.poll(async () => (await stage.boundingBox())!.width).toBeGreaterThan(before.width);
		const enlarged = (await stage.boundingBox())!;
		expect(Math.abs(enlarged.x + enlarged.width * point.x - anchor.x)).toBeLessThan(1.5);
		expect(Math.abs(enlarged.y + enlarged.height * point.y - anchor.y)).toBeLessThan(1.5);
		expect(await viewport.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
		expect(await page.evaluate(() => window.devicePixelRatio)).toBe(hostScale);
		expect((await viewer.locator('.ash-sessions-pdf-controls').boundingBox())!.height).toBe(controlsHeight);
		const scrollBefore = await viewport.evaluate(element => element.scrollTop);
		await page.mouse.wheel(0, 120);
		await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(scrollBefore);
		expect((await stage.boundingBox())!.width).toBeCloseTo(enlarged.width, 1);
		await page.keyboard.down(modifier);
		try { await page.mouse.wheel(0, 120); } finally { await page.keyboard.up(modifier); }
		await expect.poll(async () => (await stage.boundingBox())!.width).toBeLessThan(enlarged.width);
		await fitPage().click();
		await expect.poll(() => viewport.evaluate(element => element.scrollLeft + element.scrollTop)).toBe(0);

		await reader.press('Control+0');
		await expect.poll(async () => (await stage.boundingBox())!.width).toBeCloseTo(400, 1);
		await reader.press('Control+=');
		await expect.poll(async () => (await stage.boundingBox())!.width).toBeGreaterThan(400);
		await reader.press('Control+-');
		await expect.poll(async () => (await stage.boundingBox())!.width).toBeCloseTo(400, 1);
		await reader.press('Control+0');
		const batched = await reader.evaluate(async element => {
			const stage = element.querySelector<HTMLElement>('.ash-sessions-pdf-stage')!;
			const before = stage.offsetWidth;
			for (const deltaY of [-10, -20]) element.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY, bubbles: true, cancelable: true, clientX: 400, clientY: 400 }));
			const immediate = stage.offsetWidth;
			await new Promise(resolve => requestAnimationFrame(resolve));
			return { before, immediate, after: stage.getBoundingClientRect().width };
		});
		expect(batched.immediate).toBe(batched.before);
		expect(batched.after).toBeCloseTo(400 * Math.exp(30 * 0.002), 1);
		await reader.evaluate(async element => {
			element.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -120, bubbles: true, cancelable: true }));
			element.dispatchEvent(new KeyboardEvent('keydown', { key: '0', ctrlKey: true, bubbles: true, cancelable: true }));
			await new Promise(resolve => requestAnimationFrame(resolve));
		});
		await expect.poll(async () => (await stage.boundingBox())!.width).toBeCloseTo(400, 1);
		await page.evaluate(() => window.aspdfTest.resize(900, 600));
		expect((await stage.boundingBox())!.width).toBeCloseTo(400, 1);
		await reader.dispatchEvent('wheel', { ctrlKey: true, deltaY: -3, deltaMode: 1, clientX: anchor.x, clientY: anchor.y });
		await expect.poll(async () => (await stage.boundingBox())!.width).toBeGreaterThan(400);
		for (let index = 0; index < 12; index++) { await reader.dispatchEvent('wheel', { ctrlKey: true, deltaY: -10000 }); }
		await expect.poll(async () => (await stage.boundingBox())!.width).toBeCloseTo(3200, 1);
		await expect(stage.locator('img')).toHaveJSProperty('naturalHeight', 2048);
		for (let index = 0; index < 20; index++) { await reader.dispatchEvent('wheel', { ctrlKey: true, deltaY: 10000 }); }
		await expect.poll(async () => (await stage.boundingBox())!.width).toBeCloseTo(40, 1);
		await expect(viewer.getByRole('button', { name: 'Save a copy', exact: true })).toBeDisabled();
	});
}

// Opt-in sustained workload; generate with scripts/pdf-stress.py --generate-only.
function stressFixture(name: 'thousand-pages.pdf' | 'large-scan.pdf'): Buffer {
	const prepared = resolve('.build/aspdf-perf/corpus', name);
	if (existsSync(prepared)) { return readFileSync(prepared); }
	const directory = mkdtempSync(resolve(tmpdir(), 'ash-pdf-stress-'));
	try {
		execFileSync(process.execPath, [
			'build/python.ts', '-B', 'scripts/pdf-stress.py', '--generate-only', '--documents', '1',
			'--corpus', directory, '--output', resolve(directory, 'result.json'),
		], { timeout: 60_000 });
		return readFileSync(resolve(directory, name));
	} finally { rmSync(directory, { recursive: true, force: true, maxRetries: 3 }); }
}

test('aspdf sustains a thousand page turns with bounded renderer state', async ({ page }, testInfo) => {
	test.skip(process.env.ASPDF_STRESS !== '1', 'Opt-in performance workload');
	test.setTimeout(600000);
	const body = stressFixture('thousand-pages.pdf');
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body, contentType: 'application/pdf' }));
	const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
	const session = await page.context().newCDPSession(page);
	const samples: unknown[] = [];
	const timings: number[] = [];
	try {
		await session.send('Performance.enable');
		await page.goto('/pdfPreview.html?scrollMode=paged');
		await page.waitForFunction(() => !!window.aspdfTest);
		await page.evaluate(() => window.aspdfTest.open());
		const viewer = page.locator('.ash-sessions-pdf-preview');
		for (let number = 1; number <= 1000; number++) {
			const started = performance.now();
			if (number > 1) { await viewer.getByRole('button', { name: 'Next page', exact: true }).click(); }
			await expect(viewer.locator('[role="status"]')).toHaveText(`Page ${number} of 1000`);
			await expect(viewer.locator('.ash-sessions-pdf-text')).toContainText(`page ${String(number).padStart(4, '0')}`);
			await expect(viewer.locator('img')).toHaveJSProperty('naturalWidth', 1200);
			timings.push(performance.now() - started);
			if (number === 100 || number % 250 === 0) {
				await session.send('HeapProfiler.collectGarbage');
				samples.push({ page: number, counters: await session.send('Memory.getDOMCounters'), metrics: await session.send('Performance.getMetrics') });
				await expect(viewer.locator('img')).toHaveCount(1);
				expect(await viewer.locator('.ash-sessions-pdf-text span').count()).toBeLessThan(20000);
			}
		}
		const counters = samples.map(value => (value as { counters: { nodes: number; jsEventListeners: number; }; }).counters);
		expect(counters.at(-1)!.nodes).toBeLessThan(counters[0]!.nodes + 500);
		expect(counters.at(-1)!.jsEventListeners).toBeLessThan(counters[0]!.jsEventListeners + 100);
		await page.evaluate(() => window.aspdfTest.dispose());
		await session.send('HeapProfiler.collectGarbage');
		samples.push({ closed: true, counters: await session.send('Memory.getDOMCounters'), metrics: await session.send('Performance.getMetrics') });
		expect(errors).toEqual([]);
	} finally {
		await testInfo.attach('aspdf-renderer-stress.json', { body: JSON.stringify({ pages: 1000, dimension: 1600, samples, timings, errors }, null, 2), contentType: 'application/json' });
		await session.detach();
	}
});

test('aspdf opens a 42 MiB scanned PDF and saves an annotation', async ({ page }) => {
	test.skip(process.env.ASPDF_STRESS !== '1', 'Opt-in performance workload');
	test.setTimeout(120000);
	const body = stressFixture('large-scan.pdf');
	await page.route('**/__aspdf_bytes', route => route.fulfill({ body, contentType: 'application/pdf' }));
	await page.goto('/pdfPreview.html?scrollMode=paged');
	await page.waitForFunction(() => !!window.aspdfTest);
	await page.evaluate(() => window.aspdfTest.open());
	const viewer = page.locator('.ash-sessions-pdf-preview');
	await expect(viewer.locator('img')).toHaveJSProperty('naturalWidth', 1200);
	await viewer.getByRole('button', { name: 'PDF comments', exact: true }).click();
	await viewer.locator('.ash-sessions-pdf-annotations textarea').first().fill('Large scan review');
	await viewer.getByRole('button', { name: 'Add note', exact: true }).click();
	await expect(viewer.locator('.ash-sessions-pdf-annotation')).toHaveCount(2);
	await viewer.getByRole('button', { name: 'Save changes', exact: true }).click();
	await expect.poll(() => page.evaluate(() => window.aspdfTest.dirty())).toBe(false);
	await page.evaluate(() => window.aspdfTest.open());
	await expect(viewer.locator('.ash-sessions-pdf-annotation textarea').last()).toHaveValue('Large scan review');
});
