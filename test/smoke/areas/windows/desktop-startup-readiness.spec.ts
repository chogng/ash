import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { arch, cpus, platform, release, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { stripVTControlCharacters } from 'node:util';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { appServerExecutablePath } from '../../../../src/ash/platform/app-server-daemon/node/appServerDaemonPackage.js';
import { Editor } from '../../../automation/editor.js';
import { launchElectron, type ElectronLaunchResult } from '../../../automation/playwrightElectron.js';
import { expect, test } from '../../../automation/test.js';
import { connectProfile } from '../sessions/sessionProfileFixture.js';

const scenarios = ['code-git', 'agents-history'] as const;
type Scenario = typeof scenarios[number];
const sampleCount = 5;
const fixtureTitle = 'Saved startup benchmark conversation';
const fixtureGoal = 'Synthetic goal restored from local history';

interface ReadinessSample {
	readonly scenario: Scenario;
	readonly index: number;
	readonly usableMs?: number;
	readonly shellReadyMs?: number;
	readonly restoredMs?: number;
	readonly historyOpenMs?: number;
	readonly historyReadyMs?: number;
	readonly historyFrameMs?: number;
	readonly error?: string;
}

test.use({ gitRepository: true });

test('Desktop startup readiness on Git and saved history', { tag: '@electron-app-server' }, async ({ testWorkspace }, testInfo) => {
	test.skip(process.env.ASH_DESKTOP_STARTUP_READINESS !== '1', 'Run explicitly to capture a startup readiness baseline.');
	test.setTimeout(180_000);
	const output = testInfo.outputPath('desktop-startup-readiness.json');
	const directory = await mkdtemp(join(tmpdir(), 'ash-startup-readiness-'));
	const appPath = resolve(process.env.ASH_SMOKE_DESKTOP_DIRECTORY ?? resolve(import.meta.dirname, '../../../..'));
	const samples: ReadinessSample[] = [];
	const profiles = new Map(scenarios.map(scenario => [scenario, join(directory, scenario)]));
	const profile = (scenario: Scenario) => profiles.get(scenario)!;
	const launch = (scenario: Scenario) => launchElectron({
		appServerMode: 'required',
		desktopDirectory: appPath,
		userDataDirectory: profile(scenario),
		workspaceDirectory: testWorkspace.directory,
		workspacePermissions: 'development',
		extraArgs: scenario === 'agents-history' ? ['--agents-window'] : [],
		windowMode: 'hidden',
	});
	const editor = (desktop: ElectronLaunchResult) => new Editor(desktop.driver.workbench.page.getByRole('tabpanel', { name: 'main.ts', exact: true }));
	const historyRow = (desktop: ElectronLaunchResult) => desktop.driver.workbench.page.locator('.ash-sessions-list-item').filter({ hasText: fixtureTitle });
	const inputs = {
		platform: platform(),
		arch: arch(),
		osRelease: release(),
		cpu: cpus()[0]?.model,
		cpuCount: cpus().length,
		electron: '',
		sampleCount,
		fixtures: 'v2: committed Git workspace, restored main.ts, visible local Chat history and click through to saved goal',
		cache: 'prepared profiles; Electron and App Server stopped between samples; OS cache retained',
		windowMode: 'hidden, GPU disabled',
		profiling: 'disabled',
	};
	const hash = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex');
	const readBuild = async () => ({
		renderer: await hash(join(appPath, '.build/desktop/renderer/ash/build-assets.json')),
		main: await hash(join(appPath, '.build/desktop/main/src/main.js')),
		backend: await hash(appServerExecutablePath({ appPath, isPackaged: false, platform: process.platform, resourcesPath: '' })),
	});
	let build: Awaited<ReturnType<typeof readBuild>> | undefined;
	let setupError: string | undefined;
	const errorText = (error: unknown): string => stripVTControlCharacters(String(error))
		.replaceAll(directory, '<profile>')
		.replaceAll(testWorkspace.directory, '<workspace>')
		.slice(0, 2000);

	async function seed(scenario: Scenario): Promise<void> {
		await mkdir(join(profile(scenario), 'profile'), { recursive: true });
		await writeFile(join(profile(scenario), 'profile', 'settings.json'), JSON.stringify({
			'workbench.locale': 'en',
			'window.startupWindow': 'ide',
			'workbench.startupEditor': 'none',
		}));
		const desktop = await launch(scenario);
		try {
			const electron = await desktop.application.evaluate(() => process.versions.electron);
			if (inputs.electron) { expect(electron).toBe(inputs.electron); }
			else { inputs.electron = electron; }
			const page = desktop.driver.workbench.page;
			if (scenario === 'code-git') {
				const showSidebar = page.getByRole('button', { name: 'Show Primary Side Bar', exact: true });
				if (await showSidebar.isVisible()) { await showSidebar.click(); }
				await page.locator('.ash-explorer .ash-tree-row').filter({ hasText: 'main.ts' }).dblclick();
				await editor(desktop).waitForEditorContents(content => content.includes('const value = 1;'));
				return;
			}
			await expect(page.locator('.ash-sessions-window')).toBeVisible();
			const connection = await connectProfile(desktop.application, undefined, testWorkspace.directory, page);
			try {
				const { session } = await connection.client.request(APP_SERVER_METHODS['session/create'], {
					commandId: 'startup-readiness-history',
					title: fixtureTitle,
					access: 'profile',
					executionTarget: null,
					agent: { type: 'default' },
				});
				await connection.client.request(APP_SERVER_METHODS['thread/goal/set'], {
					threadId: session.threads[0]!.threadId,
					objective: fixtureGoal,
					status: 'paused',
				});
			} finally {
				await connection.close();
			}
			await historyRow(desktop).click();
			await expect(page.locator('.ash-native-chat-widget .ash-chat-goal-banner')).toContainText(fixtureGoal);
		} finally {
			await desktop.quit();
		}
	}

	async function measure(scenario: Scenario, index: number): Promise<void> {
		let desktop: ElectronLaunchResult | undefined;
		let result: Omit<ReadinessSample, 'scenario' | 'index'> = {};
		const start = performance.now();
		try {
			desktop = await launch(scenario);
			const page = desktop.driver.workbench.page;
			if (scenario === 'code-git') {
				const restoredEditor = editor(desktop);
				await restoredEditor.waitForEditorContents(content => content.includes('const value = 1;'));
				await expect(restoredEditor.input).toHaveAttribute('aria-readonly', 'false');
			} else {
				await expect(historyRow(desktop)).toBeVisible();
			}
			result = { usableMs: performance.now() - start };
			const prefix = scenario === 'code-git' ? 'ash.workbench' : 'ash.sessions';
			await expect.poll(() => page.evaluate(name => performance.getEntriesByName(name).length, `${prefix}.restored`)).toBe(1);
			const times = await page.evaluate(prefix => ({
				shellReadyMs: performance.getEntriesByName(`${prefix}.shell-ready`)[0]?.startTime,
				restoredMs: performance.getEntriesByName(`${prefix}.restored`)[0]?.startTime,
			}), prefix);
			expect(times.shellReadyMs).toBeGreaterThan(0);
			expect(times.restoredMs).toBeGreaterThanOrEqual(times.shellReadyMs!);
			result = { ...result, ...times };
			if (scenario === 'agents-history') {
				const row = historyRow(desktop);
				// Measure opening saved history, not clicking a warm, already displayed conversation.
				await expect(row).not.toHaveAttribute('aria-current', 'page');
				// Separate the real click and the first frame with the goal from driver
				// actionability checks, IPC and assertion polling.
				await page.evaluate(goal => {
					document.addEventListener('click', () => {
						const start = window.performance.now();
						const check = () => {
							const banner = document.querySelector('.ash-native-chat-widget .ash-chat-goal-banner');
							if (banner?.textContent?.includes(goal) && banner.getClientRects().length) {
								window.performance.measure('ash.smoke.history-frame', { start });
							} else {
								requestAnimationFrame(check);
							}
						};
						requestAnimationFrame(check);
					}, { capture: true, once: true });
				}, fixtureGoal);
				const openStart = performance.now();
				await row.click();
				await expect(row).toHaveAttribute('aria-current', 'page');
				await expect(page.locator('.ash-native-chat-widget .ash-chat-goal-banner')).toContainText(fixtureGoal);
				// Keep the launch-to-content measurement independent of the click-only timer.
				const goalVisible = performance.now();
				const frame = await page.waitForFunction(() => window.performance.getEntriesByName('ash.smoke.history-frame')[0]?.duration);
				const historyFrameMs = await frame.jsonValue();
				result = { ...result, historyOpenMs: goalVisible - openStart, historyReadyMs: goalVisible - start, historyFrameMs };
			}
		} catch (error) {
			result = { ...result, error: errorText(error) };
		} finally {
			try {
				await desktop?.quit();
			} catch (error) {
				result = { ...result, error: [result.error, errorText(error)].filter(Boolean).join('\n') };
			}
			samples.push({ scenario, index, ...result });
		}
	}

	try {
		if (process.env.ASH_DESKTOP_STARTUP_TRACE === '1' || process.env.ASH_DESKTOP_STARTUP_PROFILE === '1') {
			throw new Error('Readiness baselines must be captured without cross-process trace or CPU profiling.');
		}
		build = await readBuild();
		for (const scenario of scenarios) { await seed(scenario); }
		for (let index = 0; index < sampleCount; index++) {
			for (const scenario of scenarios) { await measure(scenario, index); }
		}
		const finalBuild = await readBuild();
		if (finalBuild.renderer !== build.renderer || finalBuild.main !== build.main || finalBuild.backend !== build.backend) {
			throw new Error('Desktop build changed during the run. Use a prepared artifact snapshot or retry after the rebuild.');
		}
	} catch (error) {
		setupError = errorText(error);
		throw error;
	} finally {
		try {
			await mkdir(testInfo.outputDir, { recursive: true });
			await writeFile(output, JSON.stringify({ kind: 'desktop-startup-readiness', schemaVersion: 1, inputs, build, samples, setupError }, null, 2));
			await testInfo.attach('desktop-startup-readiness', { path: output, contentType: 'application/json' });
			console.log(`ASH_DESKTOP_STARTUP_READINESS_REPORT ${output}`);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}
	expect(samples.filter(sample => sample.error)).toEqual([]);
});
