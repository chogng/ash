// Performance pass only. Use runScenario with the same steps for video and trace evidence.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { withProcessRun } from '../../../build/processes.ts';
import { launchElectron } from '../../automation/playwrightElectron.ts';
import type { Scenario } from './runScenario.ts';

const root = resolve(import.meta.dirname, '../../..');
const script = join(root, 'scripts/folding-desktop.cjs');

if (!process.env.ASH_FOLD_WORKER) {
	await withProcessRun(root, async (run, env) => {
		const ash = await run.command(process.execPath, [process.argv[1]], { ...env, ASH_FOLD_WORKER: '1' });
		// Keep the profile path short enough for VS Code's Unix domain sockets.
		process.exitCode = ash.code || (await run.command(process.execPath, [script], process.env)).code;
	});
} else {
	const scenario: Scenario = (await import(pathToFileURL(script).href)).default;
	const userDataDirectory = join(process.env.TMPDIR!, 'user');
	mkdirSync(join(userDataDirectory, 'profile'), { recursive: true });
	writeFileSync(join(userDataDirectory, 'profile/settings.json'), JSON.stringify(scenario.userSettings));
	const session = await launchElectron({
		appServerMode: 'required', windowMode: 'active', desktopDirectory: root,
		userDataDirectory, workspaceDirectory: scenario.workspacePath, workspacePermissions: 'development',
	});
	try {
		const { driver, application } = session;
		const window = await application.browserWindow(driver.currentPage);
		await window.evaluate(win => win.setSize(1440, 900));
		await window.dispose();
		for (const step of scenario.steps) {
			await step.run({
				app: application, driver, code: driver, page: driver.currentPage, workbench: driver.workbench,
				skip(reason) { throw new Error(reason); },
			});
		}
	} finally {
		await session.close();
	}
}
