// Bundle with the repository's Electron test driver. See README.md.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchElectron } from '../../automation/playwrightElectron.ts';
import desktop from './desktop.cjs';

let interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { interrupted = true; });

async function trial(count) {
	const userDataDirectory = await mkdtemp(join(tmpdir(), 'ash-scenario-'));
	const options = {
		desktopDirectory: process.env.ASH_SMOKE_DESKTOP_DIRECTORY ?? process.cwd(),
		userDataDirectory, windowMode: 'inactive', appServerMode: 'required',
	};
	let session;
	try {
		const launch = async () => {
			if (interrupted) throw Error('Benchmark interrupted');
			const start = performance.now();
			const milestones = {};
			session = await launchElectron(options, name => { milestones[name] = performance.now() - start; });
			return { start, milestones };
		};
		const ide = await launch();
		const ideMarks = await desktop.startupMarks(session.driver.workbench.page);
		const { firstWindow, firstWindowMarks, trials: [sheet] } = await desktop.measure(
			{ app: session.application, workbench: session.driver.workbench }, [count], true,
		);
		const agentVisible = await session.application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
			.some(w => w.webContents.getURL().endsWith('/sessions/electron-browser/sessions.html') && w.isVisible() && !w.isMinimized()));
		assert.ok(agentVisible);
		await session.quit();
		session = undefined;
		// Only restore the Agent Window. The first process saved the actual editor layout and active tab.
		await writeFile(join(userDataDirectory, 'profile', 'settings.json'), JSON.stringify({ 'window.startupWindow': 'agents', 'window.restoreWindows': 'all' }));
		const startup = await launch();
		const page = session.driver.workbench.page;
		const restart = await desktop.settled(page, sheet.value) - startup.start;
		const restartMarks = await desktop.startupMarks(page);
		await desktop.checkLastRow(page, count);
		const visible = await session.application.evaluate(({ BrowserWindow }) =>
			BrowserWindow.getAllWindows().filter(w => w.isVisible() && !w.isMinimized()).length);
		assert.equal(visible, 1);
		await session.quit();
		session = undefined;
		console.log('STARTUP_RESULT', JSON.stringify({
			...sheet, firstWindow, firstWindowMarks, ide: ide.milestones, ideMarks,
			startup: startup.milestones, restart, restartMarks, visible,
		}));
	} finally {
		try { await session?.close(); }
		finally { await rm(userDataDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
	}
}

for (const count of desktop.sizes) await trial(count);
