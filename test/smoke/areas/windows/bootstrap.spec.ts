import { readDesktopStorage } from '../../../automation/storage.js';
import { _electron, chromium, expect, test, type TestInfo } from '@playwright/test';
import { test as ashTest } from '../../../automation/test.js';
import type { Menu, Tray } from 'electron';
import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveElectronConfiguration, type ElectronConfiguration } from '../../../automation/electron.js';
import { launchElectron } from '../../../automation/playwrightElectron.js';
import { isProcessRunning } from '../../../../build/processes.ts';
import { Workbench } from '../../../automation/workbench.js';
import { URI } from '../../../../src/ash/base/common/uri.js';

const desktop = resolve(import.meta.dirname, '../../../..');
const mainOutput = resolve(desktop, '.build/desktop/main/src');

interface ShellProbe {
	__ashTray: Tray;
	__ashTrayMenu: Menu;
	__ashTrayTooltip: string;
	__ashQuitVetoCount: number;
}

async function writeShellEntry(testInfo: TestInfo): Promise<string> {
	const entry = testInfo.outputPath('late-start.mjs');
	await writeFile(entry, `
import { app, Tray } from 'electron/main';
import { writeFileSync } from 'node:fs';
import { bootstrapElectronMain } from ${JSON.stringify(pathToFileURL(join(mainOutput, 'bootstrap.js')).href)};
bootstrapElectronMain();
app.setAppPath(${JSON.stringify(desktop)});
const setToolTip = Tray.prototype.setToolTip;
Tray.prototype.setToolTip = function(text) {
	globalThis.__ashTray = this;
	globalThis.__ashTrayTooltip = text;
	setToolTip.call(this, text);
};
const setContextMenu = Tray.prototype.setContextMenu;
Tray.prototype.setContextMenu = function(menu) {
	globalThis.__ashTrayMenu = menu;
	setContextMenu.call(this, menu);
};
app.on('quit', () => writeFileSync(${JSON.stringify(testInfo.outputPath('tray-cleanup.json'))}, JSON.stringify({ destroyed: globalThis.__ashTray.isDestroyed() })));
void app.whenReady().then(async () => {
	const { startElectronApplication } = await import(${JSON.stringify(pathToFileURL(join(mainOutput, 'ash/code/electron-main/main.js')).href)});
	startElectronApplication();
});
`);
	return entry;
}


for (const scenario of [
	{ name: 'missing settings', settings: undefined },
	{ name: 'retired Sample JSONC setting', settings: '{\n// startup mode\n"workbench.mode":"sample",\n}' },
	{ name: 'unregistered mode', settings: '{"workbench.mode":"unknown"}' },
	{ name: 'obsolete settings wrapper', settings: '{"version":1,"values":{"workbench.mode":"sample"}}' },
]) {
	test(`Desktop startup opens the fixed Workbench with ${scenario.name}`, { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
		const userDataDirectory = testInfo.outputPath('user-data');
		const profile = join(userDataDirectory, 'profile');
		await mkdir(profile, { recursive: true });
		if (scenario.settings !== undefined) await writeFile(join(profile, 'settings.json'), scenario.settings);
		const configuration = resolveElectronConfiguration({ appServerMode: 'disabled', userDataDirectory });
		const environment = { ...configuration.env };
		environment.ASH_WORKBENCH_MODE = 'sample'; // Retired launch input must not select a product.
		const application = await _electron.launch({ executablePath: configuration.executablePath, args: [...configuration.args], cwd: configuration.cwd, env: environment });
		try {
			const page = await application.firstWindow();
			await expect(page.locator('.ash-workbench')).toBeVisible();
			expect(new URL(page.url()).searchParams.get('ash-workbench-mode')).toBeNull();
			if (scenario.name === 'retired Sample JSONC setting') {
				const source = await readFile(join(profile, 'settings.json'), 'utf8');
				expect(source).toContain('// startup mode');
				expect(source).toBe(scenario.settings);
			}
		} finally {
			await application.close();
		}
	});
}

for (const theme of ['ash-dark', 'ash-high-contrast-light']) {
	ashTest.describe(`Startup theme ${theme}`, () => {
		ashTest.use({ electronUserSettings: { 'workbench.colorTheme': theme, 'window.autoDetectColorScheme': false, 'window.autoDetectHighContrast': false } });
		ashTest(`Desktop applies the selected ${theme} theme during startup`, { tag: ['@electron-app-server'] }, async ({ workbench }) => {
			const source = JSON.parse(await readFile(join(desktop, 'extensions/theme-defaults/themes', `${theme}.json`), 'utf8'));
			const page = workbench.page;
			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			for (let iteration = 0; iteration < 2; iteration++) {
				if (iteration) await page.reload();
				await workbench.waitForReady();
				await expect(page.locator('.ash-workbench')).not.toHaveAttribute('inert');
				await expect(page.locator('#ash-parts-splash')).toHaveCount(0);
				await expect.poll(() => page.locator('.ash-workbench').evaluate(element => getComputedStyle(element)
					.getPropertyValue('--ash-workbench-background').trim())).toBe(source.colors['workbench.background'].toLowerCase());
			}
			expect(errors).toEqual([]);
		});
	});
}

for (const hasWorkbench of [false, true]) {
	test(`packaged startup rejects an incomplete renderer with Workbench ${hasWorkbench ? 'present' : 'missing'}`, { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
		const packagedRoot = testInfo.outputPath('package');
		await mkdir(packagedRoot, { recursive: true });
		if (hasWorkbench) {
			const workbenchRoot = join(packagedRoot, 'dist', 'renderer', 'ash', 'electron-browser', 'workbench');
			await mkdir(workbenchRoot, { recursive: true });
			await writeFile(join(workbenchRoot, 'workbench.html'), '<!doctype html>');
		}
		const entry = testInfo.outputPath('packaged-start.mjs');
		await writeFile(entry, `
import { app } from 'electron/main';
import { bootstrapElectronMain } from ${JSON.stringify(pathToFileURL(join(mainOutput, 'bootstrap.js')).href)};
bootstrapElectronMain();
app.setAppPath(${JSON.stringify(packagedRoot)});
Object.defineProperty(app, 'isPackaged', { value: true });
try {
	const { startElectronApplication } = await import(${JSON.stringify(pathToFileURL(join(mainOutput, 'ash/code/electron-main/main.js')).href)});
	await startElectronApplication();
} catch (error) {
	console.error(error);
	app.exit(1);
}
`);
		const configuration = resolveElectronConfiguration({ appServerMode: 'disabled', userDataDirectory: testInfo.outputPath('user-data') });
		const result = await runUntilExit({ ...configuration, args: configuration.args.map(argument => argument === desktop ? entry : argument) });
		expect(result.code).toBe(1);
		expect(result.output).toContain('Packaged Ash renderer is incomplete');
		expect(result.output).toContain(hasWorkbench ? join('sessions', 'electron-browser', 'sessions.html') : 'workbench.html');
	});
}

for (const boundary of ['readiness', 'initialization'] as const) {
	test(`Desktop quit during ${boundary} drains startup before closing services`, { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
		const userDataDirectory = testInfo.outputPath('user-data');
		const statePath = join(userDataDirectory, 'User', 'globalStorage', 'storage.json');
		const savedSession = { windowSession: { pendingRestoration: true } };
		await mkdir(join(userDataDirectory, 'User', 'globalStorage'), { recursive: true });
		await writeFile(statePath, JSON.stringify(savedSession));
		const resultPath = testInfo.outputPath('shutdown.json');
		const entry = testInfo.outputPath('quit-during-startup.mjs');
		await writeFile(entry, `
import { app, BrowserWindow } from 'electron/main';
import { writeFileSync } from 'node:fs';
import { bootstrapElectronMain } from ${JSON.stringify(pathToFileURL(join(mainOutput, 'bootstrap.js')).href)};
import { LoggerService } from ${JSON.stringify(pathToFileURL(join(mainOutput, 'ash/platform/log/electron-main/loggerService.js')).href)};
import { startElectronApplication } from ${JSON.stringify(pathToFileURL(join(mainOutput, 'ash/code/electron-main/main.js')).href)};
bootstrapElectronMain();
app.setAppPath(${JSON.stringify(desktop)});
const events = [];
const initialize = LoggerService.prototype.initialize;
const close = LoggerService.prototype.close;
LoggerService.prototype.close = async function() {
	events.push('closed-services');
	await close.call(this);
};
app.on('quit', () => writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({ events, windows: BrowserWindow.getAllWindows().length })));
const electronReady = app.whenReady();
void (async () => {
	if (${JSON.stringify(boundary)} === 'readiness') {
		let releaseReady;
		app.whenReady = () => new Promise(resolve => { releaseReady = resolve; });
		await startElectronApplication();
		await electronReady;
		events.push('quit-before-ready');
		app.quit();
		releaseReady();
	} else {
		LoggerService.prototype.initialize = async function() {
			events.push('initializing');
			app.quit();
			await initialize.call(this);
			events.push('initialized');
		};
		await startElectronApplication();
	}
})();
`);
		const configuration = resolveElectronConfiguration({ appServerMode: 'disabled', userDataDirectory });
		const result = await runUntilExit({ ...configuration, args: configuration.args.map(argument => argument === desktop ? entry : argument) });
		expect(result.code, result.output).toBe(0);
		expect(result.output).not.toContain('Failed to start Ash');
		expect(result.output).not.toContain('disposed');
		expect(result.output).not.toContain('Failed to persist Desktop log');
		expect(JSON.parse(await readFile(resultPath, 'utf8'))).toEqual({ events: boundary === 'readiness' ? ['quit-before-ready', 'closed-services'] : ['initializing', 'initialized', 'closed-services'], windows: 0 });
		expect(JSON.parse(await readFile(statePath, 'utf8'))).toEqual(savedSession);
	});
}

test('macOS quits with an unresponsive profile file watcher', { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
	test.skip(process.platform !== 'darwin', 'macOS isolates FSEvents in a utility process');
	const session = await launchElectron({ appServerMode: 'disabled', userDataDirectory: testInfo.outputPath('user-data') });
	let watcherPid: number | undefined;
	try {
		const watchers = await session.application.evaluate(({ app }) => app.getAppMetrics().filter(metric => metric.name === 'Ash File Watcher').map(metric => metric.pid));
		expect(watchers).toHaveLength(1);
		watcherPid = watchers[0]!;
		// Suspend only this profile's watcher. Main must finish even if native watch teardown cannot run.
		process.kill(watcherPid, 'SIGSTOP');
		await session.quit();
		expect(session.process.exitCode).toBe(0);
		await expect.poll(() => isProcessRunning(watchers[0]!)).toBe(false);
	} finally {
		if (watcherPid && isProcessRunning(watcherPid)) process.kill(watcherPid, 'SIGKILL');
		await session.close();
	}
});

for (const failure of ['rejection', 'synchronous throw'] as const) {
	test(`Desktop drains storage before closing the logger after a shutdown ${failure}`, { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
		const userDataDirectory = testInfo.outputPath('user-data');
		const resultPath = testInfo.outputPath('shutdown.json');
		const entry = testInfo.outputPath('quit-with-service-failure.mjs');
		await mkdir(userDataDirectory, { recursive: true });
		await writeFile(entry, `
import { app } from 'electron/main';
import { writeFileSync } from 'node:fs';
import { bootstrapElectronMain } from ${JSON.stringify(pathToFileURL(join(mainOutput, 'bootstrap.js')).href)};
import { LoggerService } from ${JSON.stringify(pathToFileURL(join(mainOutput, 'ash/platform/log/electron-main/loggerService.js')).href)};
import { StorageMainService } from ${JSON.stringify(pathToFileURL(join(mainOutput, 'ash/platform/storage/electron-main/storageMainService.js')).href)};
import { UserKeyboardLayoutMainService } from ${JSON.stringify(pathToFileURL(join(mainOutput, 'ash/platform/keyboardLayout/electron-main/userKeyboardLayoutMainService.js')).href)};
import { startElectronApplication } from ${JSON.stringify(pathToFileURL(join(mainOutput, 'ash/code/electron-main/main.js')).href)};
bootstrapElectronMain();
app.setAppPath(${JSON.stringify(desktop)});
const events = [];
const keyboardFailed = Promise.withResolvers();
// Hold storage until Main identifies the outstanding service at its normal log level.
const slowStorage = ${JSON.stringify(failure)} === 'rejection';
const reported = Promise.withResolvers();
const createLogger = LoggerService.prototype.createLogger;
LoggerService.prototype.createLogger = function(...args) {
	const logger = createLogger.apply(this, args);
	const warn = logger.warn;
	logger.warn = function(category, message, detail) {
		warn.call(this, category, message, detail);
		if (category === 'lifecycle' && detail?.phase === 'services') reported.resolve();
	};
	return logger;
};
const failKeyboard = () => {
	events.push('keyboard-failed');
	keyboardFailed.resolve();
	throw new Error('Deliberate keyboard layout shutdown failure');
};
const closeKeyboard = UserKeyboardLayoutMainService.prototype.close;
UserKeyboardLayoutMainService.prototype.close = function() {
	if (${JSON.stringify(failure)} === 'synchronous throw') {
		this.dispose();
		failKeyboard();
	}
	return closeKeyboard.call(this).then(failKeyboard);
};
const closeStorage = StorageMainService.prototype.close;
StorageMainService.prototype.close = async function() {
	// Start real disk work once the other participant has failed.
	await keyboardFailed.promise;
	if (slowStorage) await reported.promise;
	await this.updateItems({ scope: 'application', id: 'application' }, 'test.shutdown', { value: 'saved', target: 'machine' });
	await closeStorage.call(this);
	events.push('storage-closed');
};
const closeLogger = LoggerService.prototype.close;
LoggerService.prototype.close = async function() {
	events.push('logger-closing');
	await closeLogger.call(this);
};
app.once('quit', () => writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify(events)));
app.once('browser-window-created', (_event, window) => {
	window.webContents.once('did-finish-load', () => setImmediate(() => app.quit()));
});
await startElectronApplication();
`);
		const configuration = resolveElectronConfiguration({ appServerMode: 'disabled', userDataDirectory });
		const result = await runUntilExit({ ...configuration, args: configuration.args.map(argument => argument === desktop ? entry : argument) });
		expect(result.code, result.output).toBe(0);
		expect(result.output).toContain('Deliberate keyboard layout shutdown failure');
		if (failure === 'rejection') {
			const logs = join(userDataDirectory, 'logs');
			const [session] = await readdir(logs);
			const entries = (await readFile(join(logs, session!, 'main.log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
			const warning = entries.find(entry => entry.message.startsWith('Main quit is still waiting'));
			expect(warning?.message).toBe('Main quit is still waiting {"phase":"services","pending":["storage"]}');
		}
		expect(JSON.parse(await readFile(resultPath, 'utf8'))).toEqual(['keyboard-failed', 'storage-closed', 'logger-closing']);
		const storage = await readDesktopStorage(userDataDirectory);
		expect(storage).toContainEqual(expect.objectContaining({
			identity: { scope: 'application', id: 'application' },
			entries: expect.objectContaining({ 'test.shutdown': { value: 'saved', target: 'machine' } }),
		}));
	});
}

test('Desktop starts when its application entry loads after Electron is ready', { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
	const userDataDirectory = testInfo.outputPath('user-data');
	// The recent-project assertions below exercise the Welcome page in both windows.
	await mkdir(join(userDataDirectory, 'profile'), { recursive: true });
	await writeFile(join(userDataDirectory, 'profile', 'settings.json'), JSON.stringify({ 'workbench.startupEditor': 'welcomePage' }));
	const configuration = resolveElectronConfiguration({ appServerMode: 'disabled', userDataDirectory });
	const entry = await writeShellEntry(testInfo);
	const application = await _electron.launch({
		executablePath: configuration.executablePath,
		args: configuration.args.map(argument => argument === desktop ? entry : argument),
		cwd: configuration.cwd,
		env: configuration.env,
	});
	try {
		const page = await application.firstWindow();
		await new Workbench(page).waitForReady();
		expect(await application.evaluate(({ app, BrowserWindow }) => ({
			ready: app.isReady(),
			windows: BrowserWindow.getAllWindows().length,
		}))).toEqual({ ready: true, windows: 1 });
		if (process.platform === 'win32' || process.platform === 'darwin') {
			await expect.poll(() => application.evaluate(() => (globalThis as typeof globalThis & ShellProbe).__ashTrayMenu?.items.map(item => item.label || item.type))).toEqual(['Show Ash', 'New Window', 'Open Agents Window', 'separator', 'Recent Folders & Workspaces', 'separator', 'Quit Ash']);
			expect(await application.evaluate(() => (globalThis as typeof globalThis & ShellProbe).__ashTrayMenu.items.find(item => item.submenu)!.submenu!.items.map(item => ({ label: item.label, enabled: item.enabled, type: item.type })))).toEqual([
				{ label: 'No Recent Projects', enabled: false, type: 'normal' },
				{ label: '', enabled: true, type: 'separator' },
				{ label: 'Clear Recently Opened', enabled: false, type: 'normal' },
			]);
			expect(await application.evaluate(() => (globalThis as typeof globalThis & { __ashTrayTooltip?: string; }).__ashTrayTooltip)).toBe('Ash');
			if (process.platform === 'darwin') {
				expect(await application.evaluate(({ app }) => app.dock!.isVisible())).toBe(configuration.env.ASH_TEST_WINDOW_MODE === undefined);
				const menuBarIconPaths = [18, 27, 36].map(size => resolve(desktop, `resources/tray/ash-black-${size}.png`));
				const menuBarIconSizes = await application.evaluate(({ nativeImage }, paths) => paths.map(path => nativeImage.createFromPath(path).getSize()), menuBarIconPaths);
				expect(menuBarIconSizes).toEqual([{ width: 18, height: 18 }, { width: 27, height: 27 }, { width: 36, height: 36 }]);
				const visibleMarkSize = await application.evaluate(({ nativeImage }, path) => {
					const image = nativeImage.createFromPath(path);
					const bitmap = image.toBitmap();
					const { width, height } = image.getSize();
					let left = width, top = height, right = -1, bottom = -1;
					for (let y = 0; y < height; y++) {
						for (let x = 0; x < width; x++) {
							if (bitmap[(y * width + x) * 4 + 3] <= 32) continue;
							left = Math.min(left, x);
							top = Math.min(top, y);
							right = Math.max(right, x);
							bottom = Math.max(bottom, y);
						}
					}
					return { width: right - left + 1, height: bottom - top + 1 };
				}, menuBarIconPaths[2]);
				expect(visibleMarkSize.width).toBeGreaterThanOrEqual(30);
				expect(visibleMarkSize.height).toBeGreaterThanOrEqual(30);
				const trayBounds = await application.evaluate(() => (globalThis as typeof globalThis & { __ashTray: { getBounds(): { width: number; height: number; }; }; }).__ashTray.getBounds());
				expect(trayBounds.width).toBeGreaterThan(0);
				expect(trayBounds.height).toBeGreaterThan(0);
			}
			await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
			await expect.poll(() => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized())).toBe(true);
			await application.evaluate(() => (globalThis as typeof globalThis & { __ashTray: { emit(event: string): void; }; }).__ashTray.emit('click'));
			await expect.poll(() => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized())).toBe(false);
			await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
			await expect.poll(() => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized())).toBe(true);
			await application.evaluate(() => (globalThis as typeof globalThis & ShellProbe).__ashTrayMenu.items.find(item => item.label === 'Show Ash')!.click({ altKey: false }));
			await expect.poll(() => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized())).toBe(false);
			await application.evaluate(() => (globalThis as typeof globalThis & ShellProbe).__ashTrayMenu.items.find(item => item.label === 'New Window')!.click({ altKey: false }));
			await expect.poll(() => application.windows().length).toBe(2);
			await new Workbench(application.windows()[1]!).waitForReady();
			const projectPath = testInfo.outputPath('tray project with spaces');
			await mkdir(projectPath, { recursive: true });
			await page.evaluate(async folderUri => {
				await globalThis.ashTestMainProcess.call('workspaces', 'addRecentlyOpened', { workspaces: [{ folderUri, label: 'Tray project' }] });
			}, URI.file(projectPath).toString());
			await expect.poll(() => application.evaluate(() => (globalThis as typeof globalThis & ShellProbe).__ashTrayMenu.items.find(item => item.submenu)!.submenu!.items[0]!.label)).toBe('Tray project');
			for (const window of application.windows()) await expect(window.locator('.ash-getting-started-recent-name')).toHaveText(['Tray project']);
			await application.evaluate(() => (globalThis as typeof globalThis & ShellProbe).__ashTrayMenu.items.find(item => item.submenu)!.submenu!.items[0]!.click({ altKey: false }));
			await expect.poll(() => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.getTitle().includes('tray project with spaces')))).toBe(true);
			await application.evaluate(() => (globalThis as typeof globalThis & ShellProbe).__ashTrayMenu.items.find(item => item.submenu)!.submenu!.items.find(item => item.label === 'Clear Recently Opened')!.click({ altKey: false }));
			await expect.poll(() => application.evaluate(() => (globalThis as typeof globalThis & ShellProbe).__ashTrayMenu.items.find(item => item.submenu)!.submenu!.items[0]!.label)).toBe('No Recent Projects');
			await expect(page.locator('.ash-getting-started-recent-name')).toHaveCount(0);
			const agentsOpened = application.waitForEvent('window');
			await application.evaluate(() => (globalThis as typeof globalThis & ShellProbe).__ashTrayMenu.items.find(item => item.label === 'Open Agents Window')!.click({ altKey: false }));
			await expect((await agentsOpened).locator('.ash-sessions-window')).toBeVisible();
			await application.evaluate(() => (globalThis as typeof globalThis & ShellProbe).__ashTrayMenu.items.find(item => item.label === 'Open Agents Window')!.click({ altKey: false }));
			expect(application.windows().filter(window => window.url().includes('sessions'))).toHaveLength(1);
			if (process.platform === 'darwin') {
				await application.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.close(); });
				await expect.poll(() => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(0);
				await application.evaluate(() => (globalThis as typeof globalThis & { __ashTray: { emit(event: string): void; }; }).__ashTray.emit('click'));
				await expect.poll(() => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
			}
		}
	} finally {
		await application.close();
	}
});

for (const choice of ['Keep Waiting', 'Reopen'] as const) {
	const target = choice === 'Keep Waiting' ? '@electron-ui' : '@electron-app-server';
	ashTest(`${choice} during macOS quit honors the decision after the last window times out`, { tag: [target, '@darwin'] }, async ({ application, workbench }) => {
		test.setTimeout(80_000);
		if (!('windows' in application)) throw new Error('Electron is required');
		await workbench.waitForReady();
		const main = application.process();
		const fixture = await application.evaluateHandle(({ BrowserWindow, dialog }, choice) => {
			const contents = BrowserWindow.getAllWindows()[0]!.webContents;
			const send = contents.send.bind(contents);
			let resume: (() => void) | undefined;
			let prompted = false;
			contents.send = (channel, ...args) => {
				if (channel === 'ash:window:prepare-quit') {
					contents.send = send;
					resume = () => send(channel, ...args);
					return;
				}
				send(channel, ...args);
			};
			const original = dialog.showMessageBox;
			Object.defineProperty(dialog, 'showMessageBox', {
				configurable: true, value: async (...args: unknown[]) => {
					dialog.showMessageBox = original;
					const options = args.at(-1) as Electron.MessageBoxOptions;
					if (!options.buttons?.includes(choice)) throw new Error('Expected the unresponsive window prompt');
					prompted = true;
					return { response: options.buttons.indexOf(choice), checkboxChecked: false };
				}
			});
			return { prompted: () => prompted, release: () => resume!() };
		}, choice);
		await application.evaluate(({ app }) => app.quit());
		await expect.poll(() => fixture.evaluate(state => state.prompted()), { timeout: 40_000 }).toBe(true);
		if (choice === 'Keep Waiting') {
			await fixture.evaluate(state => state.release());
			await expect.poll(() => main.exitCode).toBe(0);
		} else {
			// Starting the replacement's required backend is gated on the pending quit being canceled.
			await expect.poll(() => workbench.page.isClosed(), { timeout: 20_000 }).toBe(true);
			const windows = application.windows();
			expect(windows).toHaveLength(1);
			await new Workbench(windows[0]!).waitForReady();
			expect(main.exitCode).toBeNull();
		}
	});
}

test('tray Quit honors a window veto, keeps services usable, and restores drafts after shutdown', { tag: ['@electron-ui', '@darwin', '@win32'] }, async ({ }, testInfo) => {
	test.setTimeout(60_000);
	const userDataDirectory = testInfo.outputPath('user-data');
	await mkdir(join(userDataDirectory, 'profile'), { recursive: true });
	await writeFile(join(userDataDirectory, 'profile', 'settings.json'), JSON.stringify({ 'workbench.locale': 'zh-cn' }));
	const configuration = resolveElectronConfiguration({ appServerMode: 'disabled', userDataDirectory });
	const entry = await writeShellEntry(testInfo);
	const options = {
		executablePath: configuration.executablePath,
		args: configuration.args.map(argument => argument === desktop ? entry : argument),
		cwd: configuration.cwd,
		env: configuration.env
	};
	let application = await _electron.launch(options);
	try {
		const page = await application.firstWindow();
		const workbench = new Workbench(page);
		await workbench.waitForReady();
		await page.keyboard.press('ControlOrMeta+N');
		const input = workbench.editors.groupAt(0).editor.input;
		await input.focus();
		await input.type('unsaved tray draft');
		await application.evaluate(({ BrowserWindow }) => {
			const contents = BrowserWindow.getAllWindows()[0]!.webContents;
			const original = contents.send.bind(contents);
			const state = globalThis as typeof globalThis & ShellProbe;
			state.__ashQuitVetoCount = 0;
			contents.send = (channel, ...args) => {
				if (channel !== 'ash:window:prepare-quit') { original(channel, ...args); return; }
				contents.send = original;
				// Simulate a renderer veto at the real close-protocol boundary, before shutdown.
				void contents.executeJavaScript(`globalThis.ash.ipcRenderer.invoke('ash:window:close-response', { kind: 'vetoed', token: ${Number(args[0])} })`).then(() => state.__ashQuitVetoCount++);
			};
		});
		await application.evaluate(() => (globalThis as typeof globalThis & ShellProbe).__ashTrayMenu.items.find(item => item.label === '退出 Ash')!.click({ altKey: false }));
		await expect.poll(() => application.evaluate(() => (globalThis as typeof globalThis & ShellProbe).__ashQuitVetoCount)).toBe(1);
		await expect(workbench.editors.groupAt(0).editor.lines.first()).toContainText('unsaved tray draft');
		await expect.poll(() => application.evaluate(() => (globalThis as typeof globalThis & ShellProbe).__ashTrayMenu.items.map(item => item.label || item.type))).toEqual(['显示 Ash', '新建窗口', '打开 Agents 窗口', 'separator', '最近的文件夹和工作区', 'separator', '退出 Ash']);
		await application.evaluate(() => (globalThis as typeof globalThis & ShellProbe).__ashTrayMenu.items.find(item => item.label === '新建窗口')!.click({ altKey: false }));
		await expect.poll(() => application.windows().length).toBe(2);
		await new Workbench(application.windows()[1]!).waitForReady();
		const closed = application.waitForEvent('close');
		await application.evaluate(() => { (globalThis as typeof globalThis & ShellProbe).__ashTrayMenu.items.find(item => item.label === '退出 Ash')!.click({ altKey: false }); });
		await closed;
		expect(JSON.parse(await readFile(testInfo.outputPath('tray-cleanup.json'), 'utf8'))).toEqual({ destroyed: true });
		application = await _electron.launch(options);
		await expect.poll(() => application.windows().length).toBe(2);
		const restored = application.windows().map(page => new Workbench(page));
		await Promise.all(restored.map(window => window.waitForReady()));
		// The two windows can finish opening in either order. Only one owns this draft.
		await expect.poll(async () => {
			const lines = await Promise.all(restored.map(window => window.editors.groupAt(0).editor.lines.allTextContents()));
			return lines.filter(text => text.includes('unsaved tray draft')).length;
		}).toBe(1);
	} finally {
		if (application.process().exitCode === null) await application.close();
	}
});

test('Windows development launcher shows the Workbench window', { tag: ['@electron-ui', '@win32'] }, async ({ }, testInfo) => {
	test.setTimeout(60_000);
	const userDataDirectory = testInfo.outputPath('user-data');
	await mkdir(userDataDirectory, { recursive: true });
	const configuration = resolveElectronConfiguration({ appServerMode: 'disabled', userDataDirectory });
	const portListener = createServer();
	await new Promise<void>(resolve => portListener.listen(0, '127.0.0.1', resolve));
	const address = portListener.address();
	if (!address || typeof address === 'string') { throw new Error('Could not reserve a CDP port'); }
	const port = address.port;
	await new Promise<void>(resolve => portListener.close(() => resolve()));
	const environment = { ...configuration.env };
	delete environment.NODE_OPTIONS;
	const child = spawn(process.execPath, [
		resolve(desktop, 'build/desktop/launch/electron.ts'),
		'--inspect=0',
		`--remote-debugging-port=${port}`,
		`--user-data-dir=${userDataDirectory}`,
	], { cwd: desktop, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
	let output = '';
	child.stderr.on('data', (chunk: Buffer) => { output = (output + chunk.toString()).slice(-16_384); });
	const closed = new Promise<void>(resolveClose => child.once('close', () => resolveClose()));
	let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined;
	try {
		await expect.poll(() => /Debugger listening on ws:\/\/127\.0\.0\.1:\d+/u.test(output), { timeout: 15_000, message: output }).toBe(true);
		await expect.poll(async () => {
			try { return (await fetch(`http://127.0.0.1:${port}/json/version`)).ok; }
			catch { return false; }
		}, { timeout: 15_000 }).toBe(true);
		browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
		const context = browser.contexts()[0];
		await expect.poll(() => context.pages().some(page => page.url().includes('/workbench/workbench.html'))).toBe(true);
		const page = context.pages().find(page => page.url().includes('/workbench/workbench.html'))!;
		await expect(page.getByText('ASH', { exact: true })).toBeVisible();
		const inspectorPort = Number(output.match(/Debugger listening on ws:\/\/127\.0\.0\.1:(\d+)/u)![1]);
		const [target] = await (await fetch(`http://127.0.0.1:${inspectorPort}/json/list`)).json() as Array<{ webSocketDebuggerUrl: string; }>;
		const socket = new WebSocket(target.webSocketDebuggerUrl);
		try {
			await new Promise<void>((resolveOpen, reject) => { socket.onopen = () => resolveOpen(); socket.onerror = reject; });
			let requestId = 0;
			const isVisible = (): Promise<boolean> => new Promise((resolveResult, reject) => {
				const id = ++requestId;
				const timer = setTimeout(() => { socket.removeEventListener('message', onMessage); reject(new Error('Electron visibility check timed out')); }, 5_000);
				const onMessage = (event: MessageEvent): void => {
					const response = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: boolean; }; exceptionDetails?: { text: string; }; }; };
					if (response.id !== id) return;
					clearTimeout(timer);
					socket.removeEventListener('message', onMessage);
					if (response.result?.exceptionDetails) { reject(new Error(response.result.exceptionDetails.text)); return; }
					resolveResult(response.result?.result?.value === true);
				};
				socket.addEventListener('message', onMessage);
				socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: "process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].isVisible()", returnByValue: true } }));
			});
			await expect.poll(isVisible, { timeout: 10_000 }).toBe(true);
		} finally { socket.close(); }
	} finally {
		await browser?.close();
		if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); }
		await closed;
	}
});

test('Desktop exits with a failure status when entry initialization fails', { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
	const configuration = resolveElectronConfiguration({ appServerMode: 'disabled', userDataDirectory: testInfo.outputPath('user-data') });
	const result = await runUntilExit({ ...configuration, env: { ...configuration.env, ASH_HOME: 'relative-profile' } });
	expect(result.code).toBe(1);
	expect(result.output).toContain('Failed to initialize Ash');
	expect(result.output).toContain('ASH_HOME must be a non-empty absolute directory path');
});

test('Desktop exits with a failure status when persistent services cannot start', { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
	const userDataDirectory = testInfo.outputPath('user-data');
	await mkdir(join(userDataDirectory, 'User', 'globalStorage', 'storage.json'), { recursive: true });
	const configuration = resolveElectronConfiguration({ appServerMode: 'disabled', userDataDirectory });
	const result = await runUntilExit(configuration);
	expect(result.code).toBe(1);
	expect(result.output).toContain('Failed to initialize Ash');
	expect(result.output).toContain('StateService.load');
});

async function runUntilExit(configuration: ElectronConfiguration): Promise<{ code: number | null; output: string; }> {
	const child = spawn(configuration.executablePath, [...configuration.args], {
		cwd: configuration.cwd,
		env: configuration.env,
		stdio: ['ignore', 'pipe', 'pipe'],
		windowsHide: true,
	});
	let output = '';
	const collect = (chunk: Buffer): void => { output = (output + chunk.toString()).slice(-16_384); };
	child.stdout.on('data', collect);
	child.stderr.on('data', collect);
	let processError: Error | undefined;
	child.once('error', error => { processError = error; });
	const closed = new Promise<void>(resolveClose => child.once('close', () => resolveClose()));
	try {
		await expect.poll(() => {
			if (processError) { throw processError; }
			return child.exitCode;
		}, { timeout: 15_000, message: 'Startup failure must terminate the Electron process' }).not.toBeNull();
		await closed;
		return { code: child.exitCode, output };
	} catch (error) {
		throw new Error(`${String(error)}\nElectron output:\n${output}`, { cause: error });
	} finally {
		if (child.exitCode === null && child.signalCode === null) { child.kill(); }
		await closed;
	}
}
