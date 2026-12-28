// Bundle with the repository's Electron test driver. See README.md.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchElectron } from '../../automation/playwrightElectron.ts';
import desktop from './desktop.cjs';

const windowMode = process.env.SHEET_WINDOW_MODE ?? 'hidden';
assert.ok(windowMode === 'hidden' || windowMode === 'inactive', 'SHEET_WINDOW_MODE must be hidden or inactive');
const visibleWindows = windowMode === 'inactive';
assert.ok(['0', '1'].includes(process.env.SHEET_REUSE ?? '0'), 'SHEET_REUSE must be 0 or 1');
const reuse = process.env.SHEET_REUSE === '1';
assert.ok(!reuse || visibleWindows, 'Native reuse requires an explicitly visible run with SHEET_WINDOW_MODE=inactive');

let interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { interrupted = true; });

async function trial(count) {
	const userDataDirectory = await mkdtemp(join(tmpdir(), 'ash-scenario-'));
	const options = {
		desktopDirectory: process.env.ASH_SMOKE_DESKTOP_DIRECTORY ?? process.cwd(),
		userDataDirectory, windowMode, appServerMode: 'required',
	};
	let session;
	try {
		await mkdir(join(userDataDirectory, 'profile'), { recursive: true });
		await writeFile(join(userDataDirectory, 'profile', 'settings.json'), JSON.stringify({ 'window.reuseAgentWindow': reuse }));
		const launch = async () => {
			if (interrupted) throw Error('Benchmark interrupted');
			const start = performance.now();
			const milestones = {};
			session = await launchElectron(options, name => { milestones[name] = performance.now() - start; });
			return { start, milestones };
		};
		const countVisible = () => session.application.evaluate(({ BrowserWindow }) =>
			BrowserWindow.getAllWindows().filter(w => w.isVisible() && !w.isMinimized()).length);
		const ide = await launch();
		if (!visibleWindows) assert.equal(await countVisible(), 0);
		const ideMarks = await desktop.startupMarks(session.driver.workbench.page);
		const { firstWindow, firstWindowMarks, trials: [sheet] } = await desktop.measure(
			{ app: session.application, workbench: session.driver.workbench }, [count], { windowMode, reuse },
		);
		if (!visibleWindows) assert.equal(await countVisible(), 0);
		await session.quit();
		session = undefined;
		// Only restore the Agent Window. The first process saved the actual editor layout and active tab.
		await writeFile(join(userDataDirectory, 'profile', 'settings.json'), JSON.stringify({ 'window.startupWindow': 'agents', 'window.restoreWindows': 'all' }));
		const startup = await launch();
		const page = session.driver.workbench.page;
		const restart = await desktop.settled(page, sheet.value, visibleWindows) - startup.start;
		const restartMarks = await desktop.startupMarks(page);
		await desktop.checkLastRow(page, count);
		const visible = await countVisible();
		assert.equal(visible, visibleWindows ? 1 : 0);
		await session.quit();
		session = undefined;
		console.log('STARTUP_RESULT', JSON.stringify({
			...sheet, windowMode, firstWindow, firstWindowMarks, ide: ide.milestones, ideMarks,
			startup: startup.milestones, restart, restartMarks, visible,
		}));
	} finally {
		try { await session?.close(); }
		finally { await rm(userDataDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
	}
}

for (const count of desktop.sizes) await trial(count);
