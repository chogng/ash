import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { expect } from '@playwright/test';
import { build } from 'esbuild';
import { withProcessRun } from '../../../../build/processes.ts';

const { values } = parseArgs({ options: {
	pdf: { type: 'string' }, from: { type: 'string', default: '4' }, pages: { type: 'string', default: '9' },
	'idle-ms': { type: 'string', default: '0' }, desktop: { type: 'string', default: '.' },
	'one-way': { type: 'boolean' }, text: { type: 'boolean' }, record: { type: 'boolean' }, help: { type: 'boolean' },
} });
if (values.help) {
	console.log('node .agents/skills/pdf-reader-tests/scripts/scroll.mjs [--pdf FILE] [--from 4] [--pages 9] [--idle-ms 0] [--one-way] [--text] [--record] [--desktop CHECKOUT]');
	process.exit(0);
}
if (process.env.ASH_PDF_READER_TEST_WORKER !== '1') {
	await withProcessRun(process.cwd(), async (run, environment) => {
		const worker = await run.command(process.execPath, process.argv.slice(1), { ...environment, ASH_PDF_READER_TEST_WORKER: '1' });
		process.exitCode = worker.code;
	});
	process.exit(process.exitCode ?? 0);
}
function integer(name, minimum) {
	const value = Number(values[name]);
	assert(Number.isSafeInteger(value) && value >= minimum, 'Invalid --' + name);
	return value;
}
const from = integer('from', 1);
const pages = integer('pages', 1);
const idleMs = integer('idle-ms', 0);
const source = await realpath(values.pdf ?? '.build/aspdf-perf/corpus/thousand-pages.pdf');
const desktop = await realpath(values.desktop);
const outputRoot = resolve('.build/pdf-reader-tests');
await mkdir(outputRoot, { recursive: true });
const output = await mkdtemp(join(outputRoot, 'scroll-'));
console.log('Evidence:', output);

// Sample the stage under the viewport center. Margins between real page rows are valid paper gaps.
function startSampling(viewport) {
	const box = viewport.getBoundingClientRect();
	const x = box.left + viewport.clientWidth / 2;
	const y = box.top + viewport.clientHeight / 2;
	const frames = [];
	let handle;
	function sample(time) {
		const hit = document.elementFromPoint(x, y);
		const stage = hit?.closest('.ash-sessions-pdf-stage');
		const image = stage?.querySelector('.ash-sessions-pdf-rasters > img:not(.ash-sessions-pdf-page-detail)');
		const preview = stage?.querySelector('.ash-sessions-pdf-page-thumbnail');
		let state = 'empty';
		if (!viewport.contains(hit)) { state = 'covered'; }
		else if (image?.naturalWidth) { state = 'full'; }
		else if (preview?.width) { state = 'preview'; }
		else if (!stage && hit?.closest('.ash-sessions-pdf-page-row')?.querySelector('.ash-sessions-pdf-stage')) { state = 'gap'; }
		let pixelScale = 0;
		for (const raster of [image, preview, ...(stage?.querySelectorAll('.ash-sessions-pdf-page-detail') ?? [])]) {
			if (!raster) { continue; }
			const bounds = raster.getBoundingClientRect();
			if (x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) { continue; }
			const width = raster instanceof HTMLImageElement ? raster.naturalWidth : raster.width;
			const height = raster instanceof HTMLImageElement ? raster.naturalHeight : raster.height;
			pixelScale = Math.max(pixelScale, Math.min(width / bounds.width, height / bounds.height));
		}
		if (state === 'empty' && pixelScale > 0) { state = 'preview'; }
		frames.push({ time, top: viewport.scrollTop, page: Number(stage?.dataset.pageNumber) || null, state,
			pixelScale, text: !!stage?.querySelector('.ash-sessions-pdf-text-content span') });
		handle = requestAnimationFrame(sample);
	}
	sample(performance.now());
	window.finishPdfSampling = () => { cancelAnimationFrame(handle); return frames; };
}

function summarize(frames, pixelRatio) {
	const intervals = [];
	let blank = 0;
	let longest = 0;
	for (let i = 1; i < frames.length; i++) {
		const dt = frames[i].time - frames[i - 1].time;
		if (dt <= 0) { continue; }
		intervals.push(dt);
		blank = frames[i - 1].state === 'empty' ? blank + dt : 0;
		longest = Math.max(longest, blank);
	}
	assert(intervals.length > 1 && frames.every(frame => frame.state !== 'covered'), 'The PDF viewport must stay visible and unobstructed');
	intervals.sort((a, b) => a - b);
	const firstMove = frames.findIndex(frame => frame.top !== frames[0].top);
	const finalMove = frames.findLastIndex(frame => frame.top !== frames.at(-1).top) + 1;
	const movingContent = firstMove < 0 ? [] : frames.slice(firstMove, finalMove + 1).filter(frame => frame.state !== 'gap');
	return {
		p95Ms: Math.round(intervals[Math.ceil(intervals.length * .95) - 1] * 10) / 10,
		longestBlankMs: Math.round(longest),
		emptySamples: frames.filter(frame => frame.state === 'empty').length,
		previewSamples: frames.filter(frame => frame.state === 'preview').length,
		nearCssDensitySamples: frames.filter(frame => frame.pixelScale >= 0.8).length,
		movingContentSamples: movingContent.length,
		displayDensitySamples: movingContent.filter(frame => frame.pixelScale >= pixelRatio * .995).length,
		pagesObserved: [...new Set(frames.map(frame => frame.page).filter(Boolean))],
	};
}

async function openReader(app, driver, file) {
	const page = driver.workbench.page;
	await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 0, y: 0, width: 1440, height: 900 }));
	const original = await app.evaluateHandle(({ dialog }) => dialog.showOpenDialog);
	try {
		await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, file);
		await driver.workbench.quickaccess.runCommand('workbench.action.files.openFile');
		await expect(page.locator('.ash-sessions-pdf-preview:visible')).toBeVisible({ timeout: 20000 });
	} finally {
		try { await app.evaluate(({ dialog }, handler) => { dialog.showOpenDialog = handler; }, original); }
		finally { await original.dispose(); }
	}
	const maximize = page.locator('.ash-sessions-titlebar [data-action-id="sessions.toggleSessionPart"] button:visible');
	if (await maximize.count()) { await maximize.click(); }
	const viewport = page.locator('.ash-sessions-pdf-continuous:visible > .ash-scrollbar-viewport');
	const ready = values.text ? '.ash-sessions-pdf-text-content span' : '.ash-sessions-pdf-rasters > img';
	await expect(viewport.locator(ready).first()).toBeAttached({ timeout: 25000 });
	const input = page.locator('.ash-sessions-pdf-page-number:visible');
	await input.fill(String(from));
	await input.press('Enter');
	const stage = viewport.locator(`[data-page-number="${from}"]`);
	await expect(stage.locator(ready).first()).toBeAttached({ timeout: 25000 });
	const fit = page.getByRole('button', { name: 'Fit width', exact: true });
	if (await fit.count()) { await fit.click(); }
	if (idleMs) { await new Promise(resolve => setTimeout(resolve, idleMs)); }
	return { page, viewport, stage };
}

async function measure({ page, viewport, stage }, batch) {
	assert.equal(await page.evaluate(() => document.visibilityState), 'visible');
	const { stride, paperWidth } = await stage.evaluate(element => ({
		stride: element.closest('.ash-sessions-pdf-page-row').getBoundingClientRect().height,
		paperWidth: element.getBoundingClientRect().width,
	}));
	const distance = Math.round(pages * stride);
	const bounds = await viewport.boundingBox();
	assert(bounds, 'PDF viewport is hidden');
	const session = await page.context().newCDPSession(page);
	try {
		await viewport.evaluate(startSampling);
		for (let leg = 0; leg < (values['one-way'] ? 1 : 4); leg++) {
			await session.send('Input.synthesizeScrollGesture', {
				x: Math.floor(bounds.x + bounds.width * .55), y: Math.floor(bounds.y + bounds.height * .5),
				yDistance: (leg % 2 ? 1 : -1) * distance, speed: Math.round(distance * 1.7), gestureSourceType: 'mouse', preventFling: true,
			});
		}
		const endOfGesture = await page.evaluate(() => performance.now());
		// Wait for the actual final center page. A margin has no text layer to wait for.
		await expect.poll(() => viewport.evaluate((view, text) => {
			const box = view.getBoundingClientRect();
			const hit = document.elementFromPoint(box.left + view.clientWidth / 2, box.top + view.clientHeight / 2);
			const stage = hit?.closest('.ash-sessions-pdf-stage');
			if (!stage) { return !text && !!hit?.closest('.ash-sessions-pdf-page-row')?.querySelector('.ash-sessions-pdf-stage'); }
			return !!stage.querySelector('.ash-sessions-pdf-rasters > img:not(.ash-sessions-pdf-page-detail)')?.naturalWidth &&
				(!text || !!stage.querySelector('.ash-sessions-pdf-text-content span'));
		}, !!values.text), { timeout: 15000, intervals: [16, 32, 64] }).toBe(true);
		await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
		const frames = await page.evaluate(() => window.finishPdfSampling());
		const sweep = frames.filter(frame => frame.time <= endOfGesture);
		const metrics = summarize(sweep, await page.evaluate(() => devicePixelRatio));
		const start = frames[0].top;
		const excursion = Math.max(...sweep.map(frame => frame.top)) - start;
		assert(excursion >= distance * .9, 'Insufficient scroll travel. Choose fewer pages or an earlier starting page.');
		if (!values['one-way']) { assert(Math.abs(frames.at(-1).top - start) < stride * .25, 'Failed to return to the starting page'); }
		const settled = frames.slice(frames.findLastIndex(frame => frame.top !== frames.at(-1).top) + 1);
		const delay = predicate => {
			const ready = settled.find(predicate);
			return ready ? Math.round(ready.time - settled[0].time) : null;
		};
		const result = { batch, ...metrics, excursion, targetDistance: distance, returnOffset: frames.at(-1).top - start,
			endPage: settled.at(-1).page, fullAfterStopMs: delay(frame => frame.state === 'full'),
			textAfterStopMs: values.text ? delay(frame => frame.text) : null, viewport: bounds, stride, paperWidth, frames };
		await writeFile(join(output, batch + '.json'), JSON.stringify(result) + '\n');
		const { frames: samples, ...summary } = result;
		console.log(JSON.stringify({ ...summary, samples: samples.length }));
	} catch (error) {
		const frames = await page.evaluate(() => window.finishPdfSampling?.()).catch(() => undefined);
		await writeFile(join(output, batch + '-failed.json'), JSON.stringify({ message: error.message, frames }));
		throw error;
	} finally { await session.detach(); }
}

const temp = await mkdtemp(join(tmpdir(), 'ash-pdf-reader-test-'));
const loader = join(output, 'launcher.mjs');
try {
	// The Desktop test launcher uses repository TS imports. Bundle it like the scenario runner.
	await build({ entryPoints: ['test/automation/playwrightElectron.ts'], outfile: loader, platform: 'node', format: 'esm', bundle: true, packages: 'external' });
	const { launchElectron } = await import(pathToFileURL(loader).href);
	const workspace = join(await realpath(temp), 'workspace');
	await mkdir(workspace);
	const file = join(workspace, 'sample.pdf');
	const userData = join(temp, 'userdata');
	await mkdir(join(userData, 'profile'), { recursive: true });
	await writeFile(join(userData, 'profile', 'settings.json'), JSON.stringify({ 'workbench.locale': 'en', 'sessions.pdf.scrollMode': 'continuous' }));
	await copyFile(source, file);
	const digest = createHash('sha256');
	for await (const chunk of createReadStream(file)) { digest.update(chunk); }
	const { application, driver, close } = await launchElectron({
		appServerMode: 'required', desktopDirectory: desktop, windowMode: 'active', extraArgs: ['--agents-window'],
		userDataDirectory: userData, workspaceDirectory: workspace, workspacePermissions: 'development',
		recordVideo: values.record ? { directory: output, size: { width: 1440, height: 900 } } : undefined,
	});
	try {
		await writeFile(join(output, 'settings.json'), JSON.stringify({ source: basename(source), sha256: digest.digest('hex'), desktop, from, pages, idleMs,
			oneWay: !!values['one-way'], requireText: !!values.text, recording: !!values.record, platform: process.platform, arch: process.arch,
			devicePixelRatio: await driver.workbench.page.evaluate(() => devicePixelRatio), versions: await application.evaluate(() => process.versions) }, null, 2));
		const reader = await openReader(application, driver, file);
		await measure(reader, 'first');
		if (!values['one-way']) { await new Promise(resolve => setTimeout(resolve, 650)); await measure(reader, 'repeat'); }
	} finally { await close(); }
} finally {
	await rm(loader, { force: true });
	await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
