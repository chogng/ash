// Run via the desktop scenario runner. Only the disposable scenario profile is writable.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdir, readFile, writeFile, stat } = require('node:fs/promises');
const { join, basename, dirname } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const grid = '.ash-sheets-editor:visible .ash-sheet-grid';
const cell = (page, address) => page.locator(grid + ' textarea[aria-label="Cell ' + address + '"]');
const now = () => performance.now();
const display = n => String(Math.round(n / 3 * 100) / 100 + 4 * n);
const rounds = Number(process.env.SHEET_ROUNDS ?? 5);
const sizes = (process.env.SHEET_SIZES ?? '10000,50000,100000').split(',').map(Number);
const settleTime = Number(process.env.SHEET_IDLE_MS ?? 0);
assert.ok(Number.isSafeInteger(rounds) && rounds > 0, 'SHEET_ROUNDS must be a positive integer');
assert.ok(sizes.every(n => [10000, 50000, 100000].includes(n)), 'Use 10000, 50000 or 100000 formulas');
assert.ok(Number.isSafeInteger(settleTime) && settleTime >= 0 && settleTime <= 2147483647, 'SHEET_IDLE_MS must be a valid timer delay');

async function onDisk(path, start, predicate) {
	while (now() - start < 12000) {
		const text = await readFile(path, 'utf8');
		const head = JSON.parse(text);
		if (predicate(head)) return { head, disk: now() - start, bytes: Buffer.byteLength(text) };
		await delay(2);
	}
	throw Error('The saved draft did not reach the expected revision');
}

async function settled(page, value, checkVisibility = false) {
	await page.waitForFunction(([a, b, visible]) => {
		if (visible && document.visibilityState !== 'visible') return false;
		const grids = [...document.querySelectorAll('.ash-sheets-editor .ash-sheet-grid')];
		const current = grids.find(element => element.offsetWidth && !element.hasAttribute('aria-busy'));
		const read = ref => current?.querySelector('textarea[aria-label="Cell ' + ref + '"]')?.value;
		return read('A1') === a && read('B1') === b;
	}, [String(value), display(value), checkVisibility], { timeout: 12000 });
	await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
	return now();
}

async function show(page, id) {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
	await page.locator('.ash-artifacts-card.sheet[data-artifact-workspace="sheet:' + id + '"]').press('Enter', { timeout: 10000 });
	await cell(page, 'A1').waitFor({ timeout: 10000 });
}

async function checkLastRow(page, count) {
	const address = page.getByRole('textbox', { name: 'Go to cell' });
	await address.fill('B' + count);
	await address.press('Enter');
	assert.equal(await cell(page, 'B' + count).inputValue(), display(1 + (count - 1) % 97));
}

async function measure({ app, workbench }, counts = sizes, { windowMode, reuse = false } = {}) {
	const checkVisibility = windowMode === 'inactive';
	const profile = await app.evaluate(() => process.env.ASH_HOME);
	assert.equal(basename(profile), 'profile');
	assert.match(basename(dirname(profile)), /^ash-scenario-[a-z0-9]+$/i);
	const directory = join(profile, 'Artifacts', 'sheets');
	await mkdir(directory, { recursive: true });
	const fixtures = [];
	for (const count of counts) {
		assert.ok([10000, 50000, 100000].includes(count));
		const id = randomUUID();
		const path = join(directory, id + '.json');
		await writeFile(path, JSON.stringify({ kind: 'sheet', title: 'Benchmark ' + count, rows: [[String(count), '=A1*2']] }), { flag: 'wx' });
		fixtures.push({ count, id, path });
	}
	const opening = now();
	let page = await workbench.openAgentsWindow('electron');
	const firstWindow = now() - opening;
	const firstWindowMarks = await startupMarks(page);
	const trials = [];
	for (const { count, id, path } of fixtures) {
		await show(page, id);
		assert.equal(await cell(page, 'A1').inputValue(), String(count));
		await cell(page, 'A1').click();
		// Optional idle interval for measuring how startup work affects the first paste.
		if (settleTime) await delay(settleTime);
		// Exercise the actual renderer handler without touching the OS clipboard.
		await page.evaluate(n => {
			const data = new DataTransfer();
			data.setData('text/plain', Array.from({ length: n }, (_, i) =>
				1 + i % 97 + '\t=ROUND(A' + (i + 1) + '/3,2)+ABS(A' + (i + 1) + '*4)').join('\n'));
			window.sheetPaste = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
		}, count);
		const start = now();
		assert.equal(await page.evaluate(() => document.activeElement.dispatchEvent(window.sheetPaste)), false);
		const [saved, paintAt] = await Promise.all([onDisk(path, start, head => head.layout?.sheets[0].height === count), settled(page, 1)]);
		const snapshot = saved.head.snapshot.id;
		assert.match(snapshot, /^[a-f0-9-]{36}$/i);
		const sidecar = join(directory, id + '.' + snapshot + '.snapshot');
		const snapshotBytes = (await stat(sidecar)).size;
		const contents = JSON.parse(await readFile(sidecar, 'utf8'))[0];
		assert.deepEqual(contents.columns[1].parts, ['=ROUND(A', 1, '/3,2)+ABS(A', 1, '*4)']);
		for (let i = 0; i < count; i++) assert.equal(contents.columns[0][i], String(1 + i % 97));
		const growth = { disk: saved.disk, paint: paintAt - start, total: Math.max(saved.disk, paintAt - start), bytes: snapshotBytes + saved.bytes };
		const inputs = [];
		let value;
		for (let round = -1; round < rounds; round++) {
			await cell(page, 'A1').click();
			value = round % 2 ? 7 : 9;
			const before = now();
			await page.keyboard.press(String(value));
			await page.keyboard.press('Enter');
			const [commit, paint] = await Promise.all([onDisk(path, before, head => head.layout.sheets[0].changes[1] === String(value)), settled(page, value)]);
			assert.equal(commit.head.snapshot.id, snapshot);
			assert.deepEqual(commit.head.layout.sheets[0].changes, [0, String(value)]);
			inputs.push({ round, disk: commit.disk, paint: paint - before, total: Math.max(commit.disk, paint - before), bytes: commit.bytes });
		}
		const previous = page;
		let openingAt, beforeOpen;
		const reopening = now();
		page = await workbench.reopenAgentsWindow(app, page, windowMode ? 'titleBar' : 'restore', result => {
			beforeOpen = result;
			openingAt = now();
		});
		const workbenchReady = now() - reopening;
		await cell(page, 'A1').waitFor({ timeout: 10000 });
		const readyAt = await settled(page, value, checkVisibility);
		const reopen = readyAt - reopening;
		const openOnly = readyAt - openingAt;
		assert.ok(openOnly >= 0 && openOnly <= reopen);
		const native = await app.evaluate(({ BrowserWindow }, before) => {
			const w = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/sessions/electron-browser/sessions.html'));
			return { ...before, reopenedId: w.id, reopenedPid: w.webContents.getOSProcessId(), visible: w.isVisible() && !w.isMinimized() };
		}, beforeOpen);
		if (checkVisibility) assert.ok(native.visibleBefore && native.visible, 'Expected a visible Agent window before closing and after reopening');
		if (windowMode === 'hidden') assert.ok(!native.visibleBefore && !native.visible, 'The benchmark exposed a hidden window');
		if (reuse) {
			assert.ok(!previous.isClosed() && previous === page, JSON.stringify(native));
			assert.equal(native.id, native.reopenedId);
			assert.equal(native.pid, native.reopenedPid);
			assert.ok(native.observed === 'hide' || native.observed === 'hidden', JSON.stringify(native));
		} else {
			assert.equal(native.observed, 'closed');
			assert.ok(previous.isClosed() && previous !== page, JSON.stringify(native));
			assert.notEqual(native.id, native.reopenedId);
		}
		const close = native.elapsed;
		assert.ok(close >= 0);
		const marks = await startupMarks(page);
		await checkLastRow(page, count);
		trials.push({ count, settleTime, growth, inputs, automatic: true, reuse, native, reopen, openOnly, workbenchReady, close, marks, value });
	}
	return { firstWindow, firstWindowMarks, trials };
}

async function startupMarks(page) {
	return page.evaluate(() => Object.fromEntries(performance.getEntriesByType('mark')
		.filter(entry => /^ash\.(?:splash|desktop|rendererApi|workbench|sessions)\.[\w-]+$/.test(entry.name))
		.map(entry => [entry.name, entry.startTime])));
}

async function run(context) {
	const { trials } = await measure(context);
	for (const trial of trials) {
		assert.ok(trial.automatic, 'Expected the selected worksheet to reopen automatically');
		console.log('SHEET_RESULT', JSON.stringify(trial));
	}
	return 'Verified saved snapshots, incremental edits, close, reopen and offscreen results for ' + sizes.join(', ') + ' formulas.';
}

module.exports = {
	id: 'sheet-save-benchmark', title: 'Sheet persistence benchmark', stepPauseMs: 0,
	steps: [{ id: 'persist', title: 'Persist large worksheets through the desktop file provider', run }],
	measure, startupMarks, checkLastRow, settled, sizes
};
