import { sessionsSettingsNavigation } from '../../../automation/sessionsSettings.js';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { URI } from '../../../../src/ash/base/common/uri.js';
import { parseWorkspace } from '../../../../src/ash/platform/workspace/common/workspace.js';
import { launchElectronApplication, type ElectronApplicationLaunchResult } from '../../../automation/playwrightElectron.js';
import { Workbench } from '../../../automation/workbench.js';
import { installMainChannelTestClient } from '../../../automation/mainProcessIpc.js';

import type { ElectronLaunchOptions } from '../../../automation/electron.js';
import type { EditorPartsState } from '../../../../src/ash/workbench/browser/parts/editor/editorParts.js';


// An update restart restores both window kinds regardless of the selected startup window.
async function quitForUpdate(session: ElectronApplicationLaunchResult, userDataDirectory: string): Promise<void> {
	const updateRestartVersion = await session.application.evaluate(({ app }) => app.getVersion());
	await session.quit();
	const path = join(userDataDirectory, 'state.json');
	const state = JSON.parse(await readFile(path, 'utf8'));
	await writeFile(path, JSON.stringify({ ...state, updateRestartVersion }));
}

for (const scaleFactor of [1, 1.25, 1.5, 1.75, 2]) {
	test(`Desktop retains logical Workbench and Agents geometry at ${scaleFactor * 100}% display scaling`, { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
		test.setTimeout(90_000);
		const userDataDirectory = testInfo.outputPath('user-data');
		await mkdir(userDataDirectory, { recursive: true });
		let application: ElectronApplication | undefined;
		let session: ElectronApplicationLaunchResult | undefined;
		try {
			session = await launch(userDataDirectory, undefined, [`--force-device-scale-factor=${scaleFactor}`]);
			application = session.application;
			const page = await application.firstWindow();
			await new Workbench(page).waitForReady();
			const defaults = await application.evaluate(({ screen }) => {
				const { bounds, workArea: area } = screen.getPrimaryDisplay();
				const width = Math.min(1200, area.width);
				const height = Math.min(800, area.height);
				return { x: Math.round(Math.max(area.x, Math.min(bounds.x + (bounds.width - 1200) / 2, area.x + area.width - width))), y: Math.round(Math.max(area.y, Math.min(bounds.y + (bounds.height - 800) / 2, area.y + area.height - height))), width, height };
			});
			await expect.poll(() => geometryDelta(application!, defaults, 'current')).toBeLessThanOrEqual(2);
			const opened = application.waitForEvent('window');
			await page.locator("[data-action-id='workbench.action.chat.openAgentsWindow.titleBar'] button").click();
			const agents = await opened;
			await expect(agents.locator('.ash-sessions-window')).toBeVisible();
			const agentsWindow = await application.browserWindow(agents);
			try {
				// DPI frame rounding can suppress an exact-coordinate collision and its
				// placement offset. Both windows must still have the same default size.
				await expect.poll(async () => {
					const bounds = await agentsWindow.evaluate(window => window.getBounds());
					return Math.max(Math.abs(bounds.width - defaults.width), Math.abs(bounds.height - defaults.height));
				}).toBeLessThanOrEqual(2);
			} finally {
				await agentsWindow.dispose();
			}
			const requested = await application.evaluate(({ BrowserWindow, screen }) => {
				const area = screen.getPrimaryDisplay().workArea;
				const width = Math.max(400, Math.min(1000, Math.floor(area.width * 0.6)));
				const height = Math.max(270, Math.min(700, Math.floor(area.height * 0.6)));
				const bounds = { x: area.x + Math.floor((area.width - width) / 2), y: area.y + Math.floor((area.height - height) / 2), width, height };
				for (const window of BrowserWindow.getAllWindows()) {
					window.setBounds(bounds);
				}
				return bounds;
			});
			// Fractional DPI rounds the operating-system frame to physical pixels.
			await expect.poll(() => geometryDelta(application!, requested, 'current')).toBeLessThanOrEqual(2);
			const expected = await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBounds());
			await quitForUpdate(session, userDataDirectory);
			application = undefined;

			const statePath = join(userDataDirectory, 'state.json');
			type Placement = { mode: string; displayId: number; bounds: typeof expected; workArea: typeof expected; };
			type WindowState = { lastActiveWindow: { uiState: Placement; }; openedWindows: { uiState: Placement; }[]; };
			const saved = JSON.parse(await readFile(statePath, 'utf8')) as { windowsState: WindowState; sessionsWindowState: WindowState; };
			await writeFile(testInfo.outputPath('saved-geometry.json'), JSON.stringify({ expected, workbench: saved.windowsState.openedWindows[0]?.uiState, agents: saved.sessionsWindowState.openedWindows[0]?.uiState }, null, 2));
			for (const [key, state] of Object.entries(saved)) {
				if (key !== 'windowsState' && key !== 'sessionsWindowState') {
					continue;
				}
				for (const { uiState } of [state.lastActiveWindow, ...state.openedWindows]) {
					expect(uiState.workArea).toBeDefined();
					// The saved logical rectangle must survive a resolution change even
					// when the previous display had twice the available work area.
					uiState.workArea.width *= 2;
					uiState.workArea.height *= 2;
					if (key === 'windowsState') {
						uiState.mode = 'maximized';
					}
				}
			}
			await writeFile(statePath, JSON.stringify(saved));
			session = await launch(userDataDirectory, undefined, [`--force-device-scale-factor=${scaleFactor}`]);
			application = session.application;
			await expect.poll(() => application!.windows().length).toBe(2);
			for (const page of application.windows()) {
				await expect(page.locator('.ash-workbench, .ash-sessions-window').first()).toBeVisible();
			}
			await expect.poll(() => application!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => window.isMaximized()).sort())).toEqual([false, true]);
			const geometryPath = testInfo.outputPath('restored-geometry.json');
			await writeFile(geometryPath, JSON.stringify({ expected, actual: await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => ({ bounds: window.getNormalBounds(), maximized: window.isMaximized() }))) }, null, 2));
			await testInfo.attach('restored-window-geometry', { path: geometryPath, contentType: 'application/json' });
			await expect.poll(() => geometryDelta(application!, expected, 'normal')).toBeLessThanOrEqual(2);
			await application.evaluate(({ BrowserWindow }) => {
				BrowserWindow.getAllWindows().find(window => window.isMaximized())!.unmaximize();
			});
			await expect.poll(() => geometryDelta(application!, expected, 'current')).toBeLessThanOrEqual(2);
			for (let restart = 0; restart < 2; restart++) {
				await quitForUpdate(session, userDataDirectory);
				application = undefined;
				session = await launch(userDataDirectory, undefined, [`--force-device-scale-factor=${scaleFactor}`]);
				application = session.application;
				await expect.poll(() => application!.windows().length).toBe(2);
				for (const page of application.windows()) {
					await expect(page.locator('.ash-workbench, .ash-sessions-window').first()).toBeVisible();
				}
				await expect.poll(() => geometryDelta(application!, expected, 'current')).toBeLessThanOrEqual(2);
			}
		} finally {
			await session?.close();
		}
	});
}

for (const scenario of [
	{ resolution: '1920 × 1080', scaleFactor: 1, width: 1920, height: 1080, expected: { width: 1200, height: 800 } },
	{ resolution: '1280 × 720', scaleFactor: 1, width: 1280, height: 720, expected: { width: 1200, height: 680 } },
	{ resolution: '1024 × 768', scaleFactor: 1, width: 1024, height: 768, expected: { width: 1024, height: 728 } },
	{ resolution: '1920 × 1080', scaleFactor: 1.5, width: 1280, height: 720, expected: { width: 1200, height: 680 } },
	{ resolution: '3840 × 2160', scaleFactor: 2, width: 1920, height: 1080, expected: { width: 1200, height: 800 } },
]) {
	test(`Desktop new windows fit simulated ${scenario.resolution} at ${scenario.scaleFactor * 100}% scaling`, { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
		const userDataDirectory = testInfo.outputPath('user-data');
		await mkdir(userDataDirectory, { recursive: true });
		// The screen adapter supplies DIP rectangles; physical frame rounding is
		// exercised separately by the actual display-scaling scenarios above.
		const session = await launch(userDataDirectory, undefined, ['--force-device-scale-factor=1']);
		const application = session.application;
		try {
			const page = await application.firstWindow();
			const workbench = new Workbench(page);
			await workbench.waitForReady();
			await application.evaluate(({ BrowserWindow, screen }, scenario) => {
				const originalAll = screen.getAllDisplays;
				const originalPrimary = screen.getPrimaryDisplay;
				const originalMatching = screen.getDisplayMatching;
				const display = {
					...screen.getPrimaryDisplay(),
					scaleFactor: scenario.scaleFactor,
					bounds: { x: 0, y: 0, width: scenario.width, height: scenario.height },
					workArea: { x: 0, y: 0, width: scenario.width, height: scenario.height - 40 },
				};
				(globalThis as { restoreTestDisplay?: () => void; }).restoreTestDisplay = () => {
					screen.getAllDisplays = originalAll;
					screen.getPrimaryDisplay = originalPrimary;
					screen.getDisplayMatching = originalMatching;
				};
				screen.getAllDisplays = () => [display];
				screen.getPrimaryDisplay = () => display;
				screen.getDisplayMatching = () => display;
				BrowserWindow.getAllWindows()[0]!.setBounds({ x: 0, y: 0, width: 800, height: 500 });
			}, scenario);
			const agents = await workbench.openAgentsWindow('electron');
			const opened = application.waitForEvent('window');
			await page.evaluate(async () => {
				const bridge = (globalThis as unknown as { ash: { ipcRenderer: { invoke(channel: string, value: unknown): Promise<unknown>; }; }; }).ash.ipcRenderer;
				await bridge.invoke('ash:window:open', {});
			});
			const empty = await opened;
			await new Workbench(empty).waitForReady();
			for (const target of [agents, empty]) {
				const window = await application.browserWindow(target);
				try {
					await expect.poll(async () => {
						const { width, height } = await window.evaluate(window => window.getBounds());
						return { width, height };
					}).toEqual(scenario.expected);
				} finally {
					await window.dispose();
				}
			}
			await testInfo.attach('window-sizing', {
				body: JSON.stringify({ ...scenario, actual: await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => window.getBounds())) }, null, 2),
				contentType: 'application/json',
			});
		} finally {
			await application.evaluate(() => {
				const context = globalThis as { restoreTestDisplay?: () => void; };
				context.restoreTestDisplay?.();
				delete context.restoreTestDisplay;
			});
			await session.close();
		}
	});
}

test('Desktop places a new Agents window on the active display of a simulated mixed-DPI desktop', { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
	const userDataDirectory = testInfo.outputPath('user-data');
	await mkdir(userDataDirectory, { recursive: true });
	const session = await launch(userDataDirectory);
	const application = session.application;
	try {
		const page = await application.firstWindow();
		await new Workbench(page).waitForReady();
		const expected = await application.evaluate(({ BrowserWindow, screen }) => {
			const originalAll = screen.getAllDisplays;
			const originalPrimary = screen.getPrimaryDisplay;
			const originalMatching = screen.getDisplayMatching;
			const display = screen.getPrimaryDisplay();
			const area = display.workArea;
			const split = Math.floor(area.width / 2);
			const primary = { ...display, id: 10, scaleFactor: 2, workArea: { ...area, x: area.x + split, width: area.width - split } };
			const secondary = { ...display, id: 20, scaleFactor: 1, workArea: { ...area, width: split } };
			primary.bounds = primary.workArea;
			secondary.bounds = secondary.workArea;
			(globalThis as { restoreTestDisplay?: () => void; }).restoreTestDisplay = () => {
				screen.getAllDisplays = originalAll;
				screen.getPrimaryDisplay = originalPrimary;
				screen.getDisplayMatching = originalMatching;
			};
			screen.getAllDisplays = () => [primary, secondary];
			screen.getPrimaryDisplay = () => primary;
			screen.getDisplayMatching = bounds => {
				const overlap = (display: typeof primary): number => {
					const area = display.workArea;
					return Math.max(0, Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x)) * Math.max(0, Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y));
				};
				return overlap(primary) > overlap(secondary) ? primary : secondary;
			};
			BrowserWindow.getAllWindows()[0]!.setBounds(primary.workArea);
			const width = Math.min(1200, primary.workArea.width);
			const height = Math.min(800, primary.workArea.height);
			return { x: Math.round(primary.workArea.x + (primary.workArea.width - width) / 2), y: Math.round(primary.workArea.y + (primary.workArea.height - height) / 2), width, height };
		});
		const opened = application.waitForEvent('window');
		await page.locator("[data-action-id='workbench.action.chat.openAgentsWindow.titleBar'] button").click();
		const agents = await opened;
		await expect(agents.locator('.ash-sessions-window')).toBeVisible();
		const agentsWindow = await application.browserWindow(agents);
		await expect.poll(async () => {
			const bounds = await agentsWindow.evaluate(window => window.getBounds());
			return Math.max(...(['x', 'y', 'width', 'height'] as const).map(key => Math.abs(bounds[key] - expected[key])));
		}).toBeLessThanOrEqual(2);
		await agentsWindow.dispose();
	} finally {
		await application.evaluate(() => {
			const context = globalThis as { restoreTestDisplay?: () => void; };
			context.restoreTestDisplay?.();
			delete context.restoreTestDisplay;
		});
		await session.close();
	}
});

for (const scaleFactor of [1, 1.25, 1.5, 1.75, 2]) {
	test(`Desktop new windows share the 1200 by 800 default after resizing the active window at ${scaleFactor * 100}% display scaling`, { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
		const userDataDirectory = testInfo.outputPath('user-data');
		await mkdir(userDataDirectory, { recursive: true });
		const session = await launch(userDataDirectory, undefined, [`--force-device-scale-factor=${scaleFactor}`]);
		try {
			const application = session.application;
			const page = await application.firstWindow();
			await new Workbench(page).waitForReady();
			const defaults = await application.evaluate(({ screen }) => {
				const area = screen.getPrimaryDisplay().workArea;
				return { width: Math.min(1200, area.width), height: Math.min(800, area.height) };
			});
			await expect.poll(async () => {
				const bounds = await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBounds());
				return Math.max(Math.abs(bounds.width - defaults.width), Math.abs(bounds.height - defaults.height));
			}).toBeLessThanOrEqual(2);
			const customBounds = await application.evaluate(({ BrowserWindow, screen }) => {
				const area = screen.getPrimaryDisplay().workArea;
				const bounds = { x: area.x, y: area.y, width: Math.min(800, area.width), height: Math.min(500, area.height) };
				const window = BrowserWindow.getAllWindows()[0]!;
				window.setBounds(bounds);
				return window.getBounds();
			});
			const openedAgents = application.waitForEvent('window');
			await page.locator("[data-action-id='workbench.action.chat.openAgentsWindow.titleBar'] button").click();
			const agents = await openedAgents;
			await expect(agents.locator('.ash-sessions-window')).toBeVisible();
			const agentsWindow = await application.browserWindow(agents);
			try {
				await expect.poll(async () => {
					const bounds = await agentsWindow.evaluate(window => window.getBounds());
					return Math.max(Math.abs(bounds.width - defaults.width), Math.abs(bounds.height - defaults.height));
				}).toBeLessThanOrEqual(2);
			} finally {
				await agentsWindow.dispose();
			}
			await expect.poll(async () => {
				const state = JSON.parse(await readFile(join(userDataDirectory, 'state.json'), 'utf8')) as { windowsState?: { lastActiveWindow?: { uiState: { bounds: { width: number; }; }; }; }; };
				return Math.abs((state.windowsState?.lastActiveWindow?.uiState.bounds.width ?? NaN) - customBounds.width);
			}).toBeLessThanOrEqual(2);
			const openedWindow = application.waitForEvent('window');
			await page.evaluate(async () => {
				const bridge = (globalThis as unknown as { ash: { ipcRenderer: { invoke(channel: string, value: unknown): Promise<unknown>; }; }; }).ash.ipcRenderer;
				await bridge.invoke('ash:window:open', {});
			});
			const empty = await openedWindow;
			await new Workbench(empty).waitForReady();
			const emptyWindow = await application.browserWindow(empty);
			try {
				await expect.poll(async () => {
					const { width, height } = await emptyWindow.evaluate(window => window.getBounds());
					return Math.max(Math.abs(width - defaults.width), Math.abs(height - defaults.height));
				}).toBeLessThanOrEqual(2);
			} finally {
				await emptyWindow.dispose();
			}
		} finally {
			await session.close();
		}
	});
}

test('Desktop adapts open Workbench and Agents windows to display changes without changing zoom or focus', { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
	const userDataDirectory = testInfo.outputPath('user-data');
	await mkdir(userDataDirectory, { recursive: true });
	// A focused OS window is needed to detect whether display changes steal focus.
	const session = await launch(userDataDirectory, undefined, ['--force-device-scale-factor=1'], { windowMode: 'active' });
	const application = session.application;
	try {
		const page = await application.firstWindow();
		await new Workbench(page).waitForReady();
		const opened = application.waitForEvent('window');
		await page.locator("[data-action-id='workbench.action.chat.openAgentsWindow.titleBar'] button").click();
		await expect((await opened).locator('.ash-sessions-window')).toBeVisible();
		const before = await application.evaluate(({ BrowserWindow, screen }) => {
			for (const window of BrowserWindow.getAllWindows()) {
				window.setBounds({ x: 120, y: 80, width: 1000, height: 700 });
			}
			const area = screen.getPrimaryDisplay().workArea;
			const width = Math.min(1000, Math.floor(area.width / 2));
			const height = Math.min(700, Math.floor(area.height / 2));
			return {
				focus: BrowserWindow.getFocusedWindow()?.id, zoom: BrowserWindow.getAllWindows().map(window => window.webContents.getZoomLevel()),
				expected: {
					x: Math.max(area.x, Math.min(120, area.x + Math.floor(area.width / 2) - width)),
					y: Math.max(area.y, Math.min(80, area.y + Math.floor(area.height / 2) - height)),
					width, height,
				},
			};
		});
		await expect.poll(() => geometryDelta(application, { x: 120, y: 80, width: 1000, height: 700 }, 'current')).toBeLessThanOrEqual(2);
		await application.evaluate(({ screen }) => {
			const originalAll = screen.getAllDisplays;
			const originalMatching = screen.getDisplayMatching;
			const display = screen.getPrimaryDisplay();
			const changed = {
				...display, workArea: {
					x: display.workArea.x, y: display.workArea.y,
					width: Math.floor(display.workArea.width / 2), height: Math.floor(display.workArea.height / 2),
				}
			};
			(globalThis as { restoreTestDisplay?: () => void; }).restoreTestDisplay = () => {
				screen.getAllDisplays = originalAll;
				screen.getDisplayMatching = originalMatching;
			};
			screen.getAllDisplays = () => [changed];
			screen.getDisplayMatching = () => changed;
			screen.emit('display-metrics-changed', {}, changed, ['workArea']);
		});
		await expect.poll(() => geometryDelta(application, before.expected, 'current')).toBeLessThanOrEqual(2);
		expect(await application.evaluate(({ BrowserWindow }) => ({
			focus: BrowserWindow.getFocusedWindow()?.id, zoom: BrowserWindow.getAllWindows().map(window => window.webContents.getZoomLevel()),
		}))).toEqual({ focus: before.focus, zoom: before.zoom });
	} finally {
		await application.evaluate(() => {
			const context = globalThis as { restoreTestDisplay?: () => void; };
			context.restoreTestDisplay?.();
			delete context.restoreTestDisplay;
		});
		await session.close();
	}
});

for (const policy of ['inherit', 'offset', 'maximized', 'fullscreen'] as const) {
	test(`Desktop shares the ${policy} dimension setting across Workbench and Agents windows`, { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
		const userDataDirectory = testInfo.outputPath('user-data');
		await mkdir(join(userDataDirectory, 'profile'), { recursive: true });
		await writeFile(join(userDataDirectory, 'profile', 'settings.json'), JSON.stringify({ 'window.newWindowDimensions': policy }));
		// Inherit/offset read the last OS-active window; fullscreen requires a shown window.
		const session = await launch(userDataDirectory, undefined, undefined, { windowMode: policy === 'maximized' ? undefined : 'active' });
		try {
			const application = session.application;
			const page = await application.firstWindow();
			await new Workbench(page).waitForReady();
			await application.evaluate(({ BrowserWindow }) => {
				const window = BrowserWindow.getAllWindows()[0]!;
				window.setFullScreen(false);
				window.unmaximize();
			});
			await expect.poll(() => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isFullScreen() || window.isMaximized()))).toBe(false);
			const original = await application.evaluate(({ BrowserWindow, screen }) => {
				const area = screen.getPrimaryDisplay().workArea;
				const window = BrowserWindow.getAllWindows()[0]!;
				window.setBounds({ x: area.x + 40, y: area.y + 40, width: Math.min(800, area.width - 100), height: Math.min(500, area.height - 100) });
				return window.getBounds();
			});
			const openedAgents = application.waitForEvent('window');
			await page.locator("[data-action-id='workbench.action.chat.openAgentsWindow.titleBar'] button").click();
			const agents = await openedAgents;
			await expect(agents.locator('.ash-sessions-window')).toBeVisible();
			const agentsWindow = await application.browserWindow(agents);
			try {
				await expect.poll(() => agentsWindow.evaluate(window => ({ maximized: window.isMaximized(), fullscreen: window.isFullScreen() }))).toEqual({ maximized: policy === 'maximized', fullscreen: policy === 'fullscreen' });
				if (policy === 'inherit' || policy === 'offset') {
					const expected = { ...original, x: original.x + (policy === 'offset' ? 30 : 0), y: original.y + (policy === 'offset' ? 30 : 0) };
					await expect.poll(async () => {
						const actual = await agentsWindow.evaluate(window => window.getBounds());
						return Math.max(...(['x', 'y', 'width', 'height'] as const).map(key => Math.abs(actual[key] - expected[key])));
					}).toBeLessThanOrEqual(2);
				}
				if (policy === 'inherit' || policy === 'offset') {
					await agentsWindow.evaluate(window => window.focus());
				}
				const openedEmpty = application.waitForEvent('window');
				await agents.evaluate(() => {
					const bridge = (globalThis as unknown as { ash: { ipcRenderer: { invoke(channel: string, value: unknown): Promise<unknown>; }; }; }).ash.ipcRenderer;
					return bridge.invoke('ash:window:open', {});
				});
				const empty = await openedEmpty;
				await new Workbench(empty).waitForReady();
				const emptyWindow = await application.browserWindow(empty);
				try {
					await expect.poll(() => emptyWindow.evaluate(window => ({ maximized: window.isMaximized(), fullscreen: window.isFullScreen() }))).toEqual({ maximized: policy === 'maximized', fullscreen: policy === 'fullscreen' });
					if (policy === 'inherit' || policy === 'offset') {
						const source = await agentsWindow.evaluate(window => window.getNormalBounds());
						const expected = { ...source, x: source.x + (policy === 'offset' ? 30 : 0), y: source.y + (policy === 'offset' ? 30 : 0) };
						await expect.poll(async () => {
							const actual = await emptyWindow.evaluate(window => window.getBounds());
							return Math.max(...(['x', 'y', 'width', 'height'] as const).map(key => Math.abs(actual[key] - expected[key])));
						}).toBeLessThanOrEqual(2);
					}
				} finally { await emptyWindow.dispose(); }
			} finally { await agentsWindow.dispose(); }
			await session.quit();
		} finally { await session.close(); }
	});
}

for (const restoreFullscreen of [false, true]) {
	test(`Desktop restores saved fullscreen for both window kinds only when enabled (${restoreFullscreen})`, { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
		const userDataDirectory = testInfo.outputPath('user-data');
		await mkdir(join(userDataDirectory, 'profile'), { recursive: true });
		await writeFile(join(userDataDirectory, 'profile', 'settings.json'), JSON.stringify({ 'window.restoreFullscreen': restoreFullscreen }));
		// Exercise real fullscreen transitions before persisting and restoring the windows.
		let session = await launch(userDataDirectory, undefined, undefined, { windowMode: 'active' });
		try {
			let application = session.application;
			const page = await application.firstWindow();
			await new Workbench(page).waitForReady();
			await new Workbench(page).openAgentsWindow('electron');
			await application.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.setFullScreen(true); });
			await expect.poll(() => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => window.isFullScreen()))).toEqual([true, true]);
			await quitForUpdate(session, userDataDirectory);
			session = await launch(userDataDirectory, undefined, undefined, { windowMode: 'active' });
			application = session.application;
			await expect.poll(() => application.windows().length).toBe(2);
			const restoredWorkbench = new Workbench(await application.firstWindow());
			await restoredWorkbench.waitForReady();
			await restoredWorkbench.openAgentsWindow('electron');
			await expect.poll(() => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => window.isFullScreen()))).toEqual([restoreFullscreen, restoreFullscreen]);
			await session.quit();
		} finally { await session.close(); }
	});
}

test('Desktop window sizing settings expose Chinese labels and keyboard selection', { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
	const userDataDirectory = testInfo.outputPath('user-data');
	await mkdir(join(userDataDirectory, 'profile'), { recursive: true });
	await writeFile(join(userDataDirectory, 'profile', 'settings.json'), '{"workbench.locale":"zh-CN"}');
	const session = await launch(userDataDirectory);
	try {
		const page = await session.application.firstWindow();
		const workbench = new Workbench(page);
		await workbench.waitForReady();
		await workbench.settingsEditor.openUserSettingsUI();
		const settings = workbench.settingsEditor.element;
		await settings.locator('[data-settings-group-id="workbench"]').click();
		await workbench.settingsEditor.selectCategory('startup');
		const dimensions = settings.locator('[data-settings-item-id="window.newWindowDimensions"]');
		await expect(dimensions).toContainText('新窗口尺寸');
		const select = dimensions.getByRole('combobox');
		await select.focus();
		await select.press('Space');
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Enter');
		await expect(select).toBeFocused();
		await expect.poll(async () => JSON.parse(await readFile(join(userDataDirectory, 'profile', 'settings.json'), 'utf8'))['window.newWindowDimensions']).toBe('inherit');
		await expect(settings.locator('[data-settings-item-id="window.restoreFullscreen"]')).toContainText('恢复全屏');
	} finally { await session.close(); }
});

test('Desktop startup window setting is shared across IDE and Agent settings with Chinese keyboard selection', { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
	test.setTimeout(90_000);
	const userDataDirectory = testInfo.outputPath('user-data');
	await mkdir(join(userDataDirectory, 'profile'), { recursive: true });
	const settingsPath = join(userDataDirectory, 'profile', 'settings.json');
	await writeFile(settingsPath, '{"workbench.locale":"zh-CN"}');
	let session = await launch(userDataDirectory);
	try {
		const page = await session.application.firstWindow();
		const workbench = new Workbench(page);
		await workbench.waitForReady();
		await workbench.settingsEditor.openUserSettingsUI();
		await workbench.settingsEditor.selectGroup('workbench');
		await workbench.settingsEditor.selectCategory('startup');
		const setting = workbench.settingsEditor.element.locator('[data-settings-item-id="window.startupWindow"]');
		await expect(setting).toContainText('启动窗口');
		const select = setting.getByRole('combobox');
		await expect(select).toHaveText('IDE');
		await select.focus();
		await select.press('Space');
		await page.keyboard.press('End');
		await page.keyboard.press('Enter');
		await expect(select).toBeFocused();
		await expect(select).toContainText('Agent 窗口');
		await expect.poll(async () => JSON.parse(await readFile(settingsPath, 'utf8'))['window.startupWindow']).toBe('agents');
		await workbench.settingsEditor.element.locator('.ash-modal-editor-close').click();

		const agents = await workbench.openAgentsWindow('electron');
		await new Workbench(agents).quickaccess.runCommand('workbench.action.openSettings');
		const agentSettings = agents.getByRole('region', { name: '设置', exact: true });
		const categories = sessionsSettingsNavigation(agentSettings).getByRole('navigation');
		await expect(categories.getByRole('button', { name: '快捷键', exact: true })).toHaveCount(0);
		await expect(categories.getByRole('button', { name: '存储', exact: true })).toHaveCount(0);
		await categories.getByRole('button', { name: '桌面应用', exact: true }).click();
		const manage = agentSettings.getByRole('button', { name: '管理存储', exact: true });
		await manage.click();
		await expect(agentSettings.getByRole('button', { name: '刷新', exact: true })).toBeVisible();
		await agents.getByRole('button', { name: '返回桌面应用', exact: true }).click();
		await expect(manage).toBeFocused();
		const startup = agentSettings.getByRole('toolbar', { name: '启动窗口', exact: true });
		const agentWindow = startup.getByRole('button', { name: 'Agent 窗口', exact: true });
		await expect(agentWindow).toHaveAttribute('aria-pressed', 'true');
		await agentWindow.press('ArrowLeft');
		const ide = startup.getByRole('button', { name: 'IDE', exact: true });
		await expect(ide).toBeFocused();
		await ide.press('Enter');
		await expect(ide).toHaveAttribute('aria-pressed', 'true');
		await expect(ide).toBeFocused();
		await expect.poll(async () => JSON.parse(await readFile(settingsPath, 'utf8'))['window.startupWindow']).toBeUndefined();
		await testInfo.attach('startup-window-setting', { body: await agents.screenshot(), contentType: 'image/png' });
		await session.quit();

		session = await launch(userDataDirectory);
		const restored = await session.application.firstWindow();
		await new Workbench(restored).waitForReady();
		await expect(restored.locator('.ash-sessions-window')).toHaveCount(0);
		expect(session.application.windows()).toHaveLength(1);
	} finally { await session.close(); }
});

for (const startupWindow of ['default', 'ide', 'agents'] as const) {
	test(`Desktop startup window ${startupWindow} restores the matching project and honors explicit targets`, { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
		test.setTimeout(90_000);
		const userDataDirectory = testInfo.outputPath('user-data');
		const folder = testInfo.outputPath('project');
		await mkdir(join(userDataDirectory, 'profile'), { recursive: true });
		await mkdir(folder, { recursive: true });
		await writeFile(join(userDataDirectory, 'profile', 'settings.json'), JSON.stringify({
			'window.startupWindow': startupWindow, 'window.restoreWindows': 'one',
		}));
		if (startupWindow === 'agents') {
			const fresh = await launch(userDataDirectory);
			try {
				await expect((await fresh.application.firstWindow()).locator('.ash-sessions-window')).toBeVisible();
				expect(fresh.application.windows()).toHaveLength(1);
				await fresh.quit();
			} finally { await fresh.close(); }
		}
		// A project launch takes priority even when startup is configured for Agents.
		let session = await launch(userDataDirectory, folder, undefined, { windowMode: 'active' });
		try {
			const page = await session.application.firstWindow();
			const workbench = new Workbench(page);
			await workbench.waitForReady();
			await expect(page.locator('.ash-sessions-window')).toHaveCount(0);
			await expect.poll(() => workspaceFolder(page)).toBe(URI.file(folder).fsPath);
			const agents = await workbench.openAgentsWindow('electron');
			const agentsWindow = await session.application.browserWindow(agents);
			try {
				await agentsWindow.evaluate(window => window.focus());
				await expect.poll(() => agentsWindow.evaluate(window => window.isFocused())).toBe(true);
			} finally { await agentsWindow.dispose(); }
			await session.quit();
			const saved = JSON.parse(await readFile(join(userDataDirectory, 'state.json'), 'utf8')) as { windowSession: { active: number; windows: { kind: string; }[]; }; };
			expect(saved.windowSession.windows[saved.windowSession.active]?.kind).toBe('sessions');

			session = await launch(userDataDirectory);
			const restored = await session.application.firstWindow();
			if (startupWindow !== 'agents') {
				await new Workbench(restored).waitForReady();
				await expect(restored.locator('.ash-sessions-window')).toHaveCount(0);
			} else {
				await expect(restored.locator('.ash-sessions-window')).toBeVisible();
			}
			await expect.poll(() => workspaceFolder(restored)).toBe(URI.file(folder).fsPath);
			expect(session.application.windows()).toHaveLength(1);
		} finally { await session.close(); }
	});
}

test('Desktop restores the Agents window after switching projects', { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
	test.setTimeout(90_000);
	const userDataDirectory = testInfo.outputPath('user-data');
	const firstProject = testInfo.outputPath('first-project');
	const nextProject = testInfo.outputPath('next-project');
	await Promise.all([firstProject, nextProject, join(userDataDirectory, 'profile')].map(path => mkdir(path, { recursive: true })));
	await writeFile(join(userDataDirectory, 'profile', 'settings.json'), '{"window.restoreWindows":"one","window.startupWindow":"agents"}');
	let session = await launch(userDataDirectory, firstProject, ['--agents-window']);
	try {
		const agents = await session.application.firstWindow();
		const ready = '.ash-sessions-window[aria-busy="false"]';
		await expect(agents.locator(ready)).toBeVisible();
		await installMainChannelTestClient(agents);

		expect(await agents.evaluate(() => globalThis.ashTestMainProcess.call('browserView', 'getBrowserViews', []))).toEqual([]);
		await expect.poll(() => workspaceFolder(agents)).toBe(URI.file(firstProject).fsPath);
		await session.application.evaluate(({ app }, folder) => {
			app.emit('second-instance', {}, [process.execPath, app.getAppPath(), '--agents-window', '--folder', folder], process.cwd(), {});
		}, nextProject);
		await expect.poll(() => workspaceFolder(agents)).toBe(URI.file(nextProject).fsPath);
		expect(session.application.windows()).toHaveLength(1);
		// Check the live checkpoint before quit can write a replacement snapshot.
		await expect.poll(async () => {
			const state = JSON.parse(await readFile(join(userDataDirectory, 'state.json'), 'utf8')) as {
				windowSession?: { windows: { kind: string; workspace: { uri?: string; }; }[]; };
			};
			return state.windowSession?.windows.find(window => window.kind === 'sessions')?.workspace.uri;
		}).toBe(URI.file(nextProject).toString());
		await session.quit();

		session = await launch(userDataDirectory);
		const restored = await session.application.firstWindow();
		await expect(restored.locator(ready)).toBeVisible();
		await installMainChannelTestClient(restored);

		expect(await restored.evaluate(() => globalThis.ashTestMainProcess.call('browserView', 'getBrowserViews', []))).toEqual([]);
		await expect.poll(() => workspaceFolder(restored)).toBe(URI.file(nextProject).fsPath);
		expect(session.application.windows()).toHaveLength(1);
	} finally {
		await session.close();
	}
});

for (const workspaceKind of ['untrusted folder', 'missing folder', 'folderless project'] as const) {
	test(`Agents starts in Chat and drops a restored ${workspaceKind}`, { tag: ['@electron-app-server'] }, async ({ }, testInfo) => {
		test.setTimeout(90_000);
		const userDataDirectory = testInfo.outputPath('user-data');
		const folder = testInfo.outputPath('project');
		const configuration = testInfo.outputPath('empty.code-workspace');
		const statePath = join(userDataDirectory, 'state.json');
		await mkdir(join(userDataDirectory, 'profile'), { recursive: true });
		if (workspaceKind === 'untrusted folder') await mkdir(folder);
		if (workspaceKind === 'folderless project') await writeFile(configuration, '{"folders":[]}');
		await writeFile(join(userDataDirectory, 'profile', 'settings.json'), '{"window.restoreWindows":"one","window.startupWindow":"agents"}');
		const workspace = workspaceKind === 'folderless project'
			? { id: 'restored-agents', configPath: URI.file(configuration).toString() }
			: { id: 'restored-agents', uri: URI.file(folder).toString() };
		await writeFile(statePath, JSON.stringify({
			windowSession: { version: 1, active: 0, windows: [{ kind: 'sessions', workspace }] },
		}));
		const options = { userDataDirectory, appServerMode: 'required' } as const;
		let session = await launchElectronApplication(options);
		const assertChatReady = async (agents: Page): Promise<void> => {
			await expect(agents.locator('.ash-sessions-window')).toHaveAttribute('aria-busy', 'false');
			await expect(agents.locator('.ash-window-mode-control button').first()).toHaveAttribute('aria-pressed', 'true');
			await expect(agents.locator('.ash-sessions-directory-permission-dialog')).toHaveCount(0);
			await expect(agents.locator('[data-part="titlebar"] .ash-icon-lock')).toHaveCount(0);
			expect(await workspaceFolder(agents)).toBeUndefined();
		};
		try {
			const agents = await session.application.firstWindow();
			await assertChatReady(agents);
			await expect.poll(async () => {
				const { windowSession } = JSON.parse(await readFile(statePath, 'utf8')) as {
					windowSession: { windows: { kind: string; workspace: { id: string; }; }[]; };
				};
				return windowSession.windows.map(({ kind, workspace }) => ({ kind, keys: Object.keys(workspace) }));
			}).toEqual([{ kind: 'sessions', keys: ['id'] }]);
			await agents.screenshot({ path: testInfo.outputPath('agents-chat-startup.png') });
			await session.quit();

			if (workspaceKind === 'untrusted folder') {
				session = await launchElectronApplication(options);
				await assertChatReady(await session.application.firstWindow());
				await session.quit();
			}
		} finally {
			await session.close();
		}
	});
}

test('Agents leaves its workspace intact when an explicit open is declined', { tag: ['@electron-app-server'] }, async ({ }, testInfo) => {
	test.setTimeout(90_000);
	const userDataDirectory = testInfo.outputPath('user-data');
	const first = testInfo.outputPath('first-project');
	const next = testInfo.outputPath('next-project');
	await Promise.all([first, next].map(folder => mkdir(folder, { recursive: true })));
	const session = await launchElectronApplication({
		userDataDirectory, appServerMode: 'required', workspaceDirectory: first, extraArgs: ['--agents-window'],
	});
	try {
		const agents = await session.application.firstWindow();
		const trust = agents.getByRole('dialog', { name: 'Trust this workspace?', exact: true });
		const cancel = trust.getByRole('button', { name: 'Cancel', exact: true });
		const openFolder = (folder: string) => session.application.evaluate(({ app }, path) => {
			app.emit('second-instance', {}, [process.execPath, app.getAppPath(), '--agents-window', '--folder', path], process.cwd(), {});
		}, folder);

		await expect(trust.getByText(URI.file(first).fsPath, { exact: true })).toBeVisible();
		await cancel.click();
		await expect.poll(() => workspaceFolder(agents)).toBeUndefined();
		await expect(agents.locator('.ash-sessions-window')).toHaveAttribute('aria-busy', 'false');

		await openFolder(first);
		await expect(trust.getByText(URI.file(first).fsPath, { exact: true })).toBeVisible();
		await trust.getByRole('button', { name: 'Trust and Open', exact: true }).click();
		await expect.poll(() => workspaceFolder(agents)).toBe(URI.file(first).fsPath);

		await openFolder(next);
		await expect(trust.getByText(URI.file(next).fsPath, { exact: true })).toBeVisible();
		expect(await workspaceFolder(agents)).toBe(URI.file(first).fsPath);
		await cancel.click();
		await expect(trust).toHaveCount(0);
		expect(await workspaceFolder(agents)).toBe(URI.file(first).fsPath);
		expect(session.application.windows()).toHaveLength(1);
		await session.quit();

		const { windowSession } = JSON.parse(await readFile(join(userDataDirectory, 'state.json'), 'utf8')) as {
			windowSession: { windows: { kind: string; workspace: { uri?: string; }; }[]; };
		};
		expect(windowSession.windows.map(({ kind, workspace }) => ({ kind, uri: workspace.uri }))).toEqual([
			{ kind: 'sessions', uri: URI.file(first).toString() },
		]);
	} finally {
		await session.close();
	}
});

test('Desktop skips unavailable and transient projects during window restoration', { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
	const userDataDirectory = testInfo.outputPath('user-data');
	const folder = testInfo.outputPath('available-project');
	const missing = testInfo.outputPath('missing-project');
	const transient = testInfo.outputPath('transient.code-workspace');
	await Promise.all([userDataDirectory, folder].map(path => mkdir(path, { recursive: true })));
	await writeFile(transient, JSON.stringify({ folders: [{ path: folder }], transient: true }));
	await writeFile(join(userDataDirectory, 'state.json'), JSON.stringify({
		windowSession: {
			version: 1,
			active: 0,
			windows: [
				{ kind: 'workbench', workspace: { id: 'missing-ide', uri: URI.file(missing).toString() } },
				{ kind: 'sessions', workspace: { id: 'missing-agents', uri: URI.file(missing).toString() } },
				{ kind: 'workbench', workspace: { id: 'transient', configPath: URI.file(transient).toString() } },
				{ kind: 'workbench', workspace: { id: 'available', uri: URI.file(folder).toString() } },
			],
		},
	}));
	const session = await launch(userDataDirectory);
	try {
		const restored = await session.application.firstWindow();
		await new Workbench(restored).waitForReady();
		expect(await workspaceFolder(restored)).toBe(folder);
		expect(session.application.windows()).toHaveLength(1);
	} finally {
		await session.close();
	}
});

test('Desktop restores open Workbench and Agents windows and honors startup intent', { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
	test.setTimeout(120_000);
	const userDataDirectory = testInfo.outputPath('user-data');
	const folder = testInfo.outputPath('folder');
	await mkdir(userDataDirectory, { recursive: true });
	await mkdir(folder, { recursive: true });
	let application: ElectronApplication | undefined;
	let session: ElectronApplicationLaunchResult | undefined;
	try {
		// These checkpoints persist the last focused window, so use real visible windows.
		session = await launch(userDataDirectory, undefined, undefined, { windowMode: 'active' });
		application = session.application;
		const workbench = await application.firstWindow();
		await new Workbench(workbench).waitForReady();
		const opened = application.waitForEvent('window');
		await workbench.locator("[data-action-id='workbench.action.chat.openAgentsWindow.titleBar'] button").click();
		const agents = await opened;
		await expect(agents.locator('.ash-sessions-window')).toBeVisible();
		const agentsWindow = await application.browserWindow(agents);
		try {
			await agentsWindow.evaluate(window => window.focus());
			await expect.poll(() => agentsWindow.evaluate(window => window.isFocused())).toBe(true);
		} finally { await agentsWindow.dispose(); }
		await quitForUpdate(session, userDataDirectory);
		application = undefined;

		const saved = JSON.parse(await readFile(join(userDataDirectory, 'state.json'), 'utf8')) as { windowSession: { active: number; windows: { kind: string; modeId?: string; }[]; }; };
		expect(saved.windowSession.windows.map(window => window.kind)).toEqual(['workbench', 'sessions']);
		expect(saved.windowSession.active).toBe(1);
		expect(saved.windowSession.windows.every(window => !('modeId' in window))).toBe(true);
		// Exercise a persisted record from before product modes were removed.
		saved.windowSession.windows.find(window => window.kind === 'sessions')!.modeId = 'code';
		await writeFile(join(userDataDirectory, 'state.json'), JSON.stringify(saved));

		session = await launch(userDataDirectory);
		application = session.application;
		await expect.poll(() => application!.windows().length).toBe(2);
		await expect(application.windows().find(page => page !== application!.windows()[0])!.locator('.ash-sessions-window')).toBeVisible();
		await application.windows()[0]!.close();
		await expect.poll(() => application!.windows().length).toBe(1);
		await writeFile(join(userDataDirectory, 'profile', 'settings.json'), '{"window.startupWindow":"agents"}');
		await session.quit();
		application = undefined;
		session = await launch(userDataDirectory);
		application = session.application;
		await expect.poll(() => application!.windows().length).toBe(1);
		await expect((await application.firstWindow()).locator('.ash-sessions-window')).toBeVisible();
		await session.quit();
		application = undefined;
		const updated = JSON.parse(await readFile(join(userDataDirectory, 'state.json'), 'utf8')) as typeof saved;
		expect(updated.windowSession.windows.every(window => !('modeId' in window))).toBe(true);

		session = await launch(userDataDirectory, folder, undefined, { windowMode: 'active' });
		application = session.application;
		await expect.poll(() => application!.windows().length).toBe(1);
		const targeted = await application.firstWindow();
		await new Workbench(targeted).waitForReady();
		await expect.poll(() => workspaceFolder(targeted)).toBe(URI.file(folder).fsPath);
		const reopenedAgents = application.waitForEvent('window');
		await targeted.locator("[data-action-id='workbench.action.chat.openAgentsWindow.titleBar'] button").click();
		const reopenedAgentPage = await reopenedAgents;
		await expect(reopenedAgentPage.locator('.ash-sessions-window')).toBeVisible();
		const reopenedAgentWindow = await application.browserWindow(reopenedAgentPage);
		try {
			await reopenedAgentWindow.evaluate(window => window.focus());
			await expect.poll(() => reopenedAgentWindow.evaluate(window => window.isFocused())).toBe(true);
		} finally { await reopenedAgentWindow.dispose(); }
		await writeFile(join(userDataDirectory, 'profile', 'settings.json'), '{"window.restoreWindows":"one","window.startupWindow":"agents"}\n');
		await session.quit();
		application = undefined;

		session = await launch(userDataDirectory);
		application = session.application;
		await expect.poll(() => application!.windows().length).toBe(1);
		const restoredAgents = await application.firstWindow();
		await expect(restoredAgents.locator('.ash-sessions-window')).toBeVisible();
		const returned = application.waitForEvent('window');
		await restoredAgents.evaluate(() => {
			const bridge = (globalThis as unknown as { ash: { ipcRenderer: { invoke(channel: string): Promise<unknown>; }; }; }).ash.ipcRenderer;
			void bridge.invoke('ash:sessions:return-to-workbench');
		});
		await new Workbench(await returned).waitForReady();
		await expect.poll(() => application!.windows().length).toBe(1);
		await writeFile(join(userDataDirectory, 'profile', 'settings.json'), '{"window.restoreWindows":"none"}\n');
		await session.quit();
		application = undefined;

		session = await launch(userDataDirectory);
		application = session.application;
		await expect.poll(() => application!.windows().length).toBe(1);
		const emptyWorkbench = await application.firstWindow();
		await new Workbench(emptyWorkbench).waitForReady();
		const preservedAgents = application.waitForEvent('window');
		await emptyWorkbench.locator("[data-action-id='workbench.action.chat.openAgentsWindow.titleBar'] button").click();
		await expect((await preservedAgents).locator('.ash-sessions-window')).toBeVisible();
		await writeFile(join(userDataDirectory, 'profile', 'settings.json'), '{"window.restoreWindows":"preserve"}\n');
		await session.quit();
		application = undefined;

		session = await launch(userDataDirectory, folder);
		application = session.application;
		await expect.poll(() => application!.windows().length).toBe(3);
		await expect.poll(async () => {
			const windows = application!.windows();
			return (await Promise.all(windows.map(page => page.locator('.ash-sessions-window').count()))).reduce((sum, count) => sum + count, 0);
		}).toBe(1);
		await writeFile(join(userDataDirectory, 'profile', 'settings.json'), '{"window.restoreWindows":"folders"}\n');
		await session.quit();
		application = undefined;

		session = await launch(userDataDirectory);
		application = session.application;
		await expect.poll(() => application!.windows().length).toBe(1);
		const folderWorkbench = await application.firstWindow();
		await new Workbench(folderWorkbench).waitForReady();
		await expect.poll(() => workspaceFolder(folderWorkbench)).toBe(URI.file(folder).fsPath);
	} finally {
		await session?.close();
	}
});

test('Workbench restores editor tabs unless editor restoration is disabled', { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
	test.setTimeout(90_000);
	const userDataDirectory = testInfo.outputPath('user-data');
	const folder = testInfo.outputPath('folder');
	await mkdir(join(userDataDirectory, 'profile'), { recursive: true });
	await mkdir(folder, { recursive: true });
	await writeFile(join(userDataDirectory, 'profile', 'settings.json'), '{"workbench.startupEditor":"welcomePage"}\n');
	let application: ElectronApplication | undefined;
	let session: ElectronApplicationLaunchResult | undefined;
	try {
		session = await launch(userDataDirectory, folder);
		application = session.application;
		const page = await application.firstWindow();
		await new Workbench(page).waitForReady();
		await expect(page.locator('.ash-getting-started')).toBeVisible();
		await page.locator('[data-part="editor"] .ash-tab').hover();
		await page.locator('[data-part="editor"] .ash-tab-close-action button').click();
		await expect(page.locator('[data-part="editor"] .ash-tab')).toHaveCount(0);
		await page.keyboard.press(process.platform === 'darwin' ? 'Meta+N' : 'Control+N');
		await expect(page.locator('[data-part="editor"] .ash-tab')).toHaveCount(1);
		await page.keyboard.press(process.platform === 'darwin' ? 'Meta+N' : 'Control+N');
		await expect(page.locator('[data-part="editor"] .ash-tab')).toHaveCount(2);
		await expect.poll(async () => (await readFile(join(userDataDirectory, 'workbench-state.json'), 'utf8')).includes('editorparts.state')).toBe(true);
		await session.quit();
		application = undefined;

		session = await launch(userDataDirectory);
		application = session.application;
		const restored = await application.firstWindow();
		await new Workbench(restored).waitForReady();
		await expect(restored.locator('[data-part="editor"] .ash-tab')).toHaveCount(2);
		await expect(restored.locator('.ash-getting-started')).toHaveCount(0);
		await writeFile(join(userDataDirectory, 'profile', 'settings.json'), '{"workbench.startupEditor":"none","workbench.editor.restoreEditors":false}\n');
		await session.quit();
		application = undefined;

		session = await launch(userDataDirectory);
		application = session.application;
		const disabled = await application.firstWindow();
		await new Workbench(disabled).waitForReady();
		await expect(disabled.locator('[data-part="editor"] .ash-tab')).toHaveCount(0);
		await disabled.keyboard.press(process.platform === 'darwin' ? 'Meta+N' : 'Control+N');
		const input = disabled.locator('[data-part="editor"] .stanza-editor-input');
		await input.focus();
		await input.type('unsaved after restart');
		await session.quit();
		application = undefined;

		session = await launch(userDataDirectory);
		application = session.application;
		const dirty = await application.firstWindow();
		await new Workbench(dirty).waitForReady();
		await expect(dirty.locator('[data-part="editor"] .ash-tab')).toHaveCount(1);
		await expect(dirty.locator('[data-part="editor"] .stanza-editor')).toContainText('unsaved after restart');
	} finally {
		await session?.close();
	}
});

for (const dirty of [false, true]) {
	test(`Workbench reopens detached editor windows with ${dirty ? 'unsaved content' : 'their tabs'}`, { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
		test.setTimeout(90_000);
		const userDataDirectory = testInfo.outputPath('user-data');
		await mkdir(join(userDataDirectory, 'profile'), { recursive: true });
		await writeFile(join(userDataDirectory, 'profile', 'settings.json'), '{"workbench.startupEditor":"none"}\n');
		const readSavedParts = async (): Promise<EditorPartsState | undefined> => {
			const saved = JSON.parse(await readFile(join(userDataDirectory, 'workbench-state.json'), 'utf8')) as {
				storages: { identity: { scope: string; }; entries: Record<string, { value: string; }>; }[];
			};
			const entry = saved.storages.find(storage => storage.identity.scope === 'workspace')?.entries['editorparts.state'];
			return entry ? JSON.parse(entry.value) as EditorPartsState : undefined;
		};
		let application: ElectronApplication | undefined;
		let session: ElectronApplicationLaunchResult | undefined;
		try {
			session = await launch(userDataDirectory);
			application = session.application;
			const page = await application.firstWindow();
			const workbench = new Workbench(page);
			await workbench.waitForReady();
			await page.keyboard.press(process.platform === 'darwin' ? 'Meta+N' : 'Control+N');
			await expect(page.locator('.ash-tab')).toHaveCount(1);
			const opened = page.context().waitForEvent('page');
			await workbench.quickaccess.runCommand('workbench.action.moveEditorToNewWindow');
			const detached = await opened;
			await expect(detached.locator('.ash-auxiliary-window-container .ash-tab')).toHaveCount(1);
			if (dirty) {
				await detached.locator('.stanza-editor-input').focus();
				await detached.locator('.stanza-editor-input').type('retained auxiliary draft');
			}
			await expect.poll(async () => (await readSavedParts())?.parts.length).toBe(2);
			await session.quit();
			application = undefined;
			const saved = await readSavedParts();
			expect(saved?.parts).toHaveLength(2);
			expect(saved?.windows).toHaveLength(2);

			session = await launch(userDataDirectory);
			application = session.application;
			await expect.poll(() => application!.windows().length).toBe(2);
			const windows = application.windows();
			const reopened = windows.find(window => window !== windows[0] && !window.isClosed());
			await expect(reopened!.locator('.ash-auxiliary-window-container .ash-tab')).toHaveCount(1);
			if (dirty) await expect(reopened!.locator('.stanza-editor')).toContainText('retained auxiliary draft');
		} finally {
			await session?.close();
		}
	});
}

test('updated version restores all windows once despite a none preference', { tag: ['@electron-ui'] }, async ({ }, testInfo) => {
	test.setTimeout(90_000);
	const userDataDirectory = testInfo.outputPath('user-data');
	await mkdir(join(userDataDirectory, 'profile'), { recursive: true });
	await writeFile(join(userDataDirectory, 'profile', 'settings.json'), '{"window.restoreWindows":"none"}\n');
	let application: ElectronApplication | undefined;
	let session: ElectronApplicationLaunchResult | undefined;
	try {
		session = await launch(userDataDirectory);
		application = session.application;
		const page = await application.firstWindow();
		await new Workbench(page).waitForReady();
		const version = await application.evaluate(({ app }) => app.getVersion());
		const opened = application.waitForEvent('window');
		await page.locator("[data-action-id='workbench.action.chat.openAgentsWindow.titleBar'] button").click();
		await expect((await opened).locator('.ash-sessions-window')).toBeVisible();
		await session.quit();
		application = undefined;

		const statePath = join(userDataDirectory, 'state.json');
		const state = JSON.parse(await readFile(statePath, 'utf8')) as Record<string, unknown>;
		await writeFile(statePath, JSON.stringify({ ...state, updateRestartVersion: version }));
		session = await launch(userDataDirectory);
		application = session.application;
		await expect.poll(() => application!.windows().length).toBe(2);
		await expect.poll(async () => (JSON.parse(await readFile(statePath, 'utf8')) as Record<string, unknown>).updateRestartVersion).toBeUndefined();
		const restoredWorkbench = new Workbench(await application.firstWindow());
		await restoredWorkbench.waitForReady();
		await restoredWorkbench.openAgentsWindow('electron');
		await session.quit();
		application = undefined;

		session = await launch(userDataDirectory);
		application = session.application;
		await expect.poll(() => application!.windows().length).toBe(1);
		await new Workbench(await application.firstWindow()).waitForReady();
	} finally {
		await session?.close();
	}
});

async function launch(userDataDirectory: string, folder?: string, extraArgs?: readonly string[], options?: Pick<ElectronLaunchOptions, 'windowMode'>): Promise<ElectronApplicationLaunchResult> {
	return launchElectronApplication({ appServerMode: 'disabled', userDataDirectory, workspaceDirectory: folder, extraArgs, ...options });
}

async function geometryDelta(application: ElectronApplication, expected: { x: number; y: number; width: number; height: number; }, kind: 'normal' | 'current'): Promise<number> {
	const bounds = await application.evaluate(({ BrowserWindow }, kind) => BrowserWindow.getAllWindows().map(window => kind === 'normal' ? window.getNormalBounds() : window.getBounds()), kind);
	return Math.max(...bounds.flatMap(rectangle => (['x', 'y', 'width', 'height'] as const).map(key => Math.abs(rectangle[key] - expected[key]))));
}

async function workspaceFolder(page: Page): Promise<string | undefined> {
	const value = await page.evaluate(() => {
		const bridge = (globalThis as unknown as { ash: { ipcRenderer: { invoke(channel: string): Promise<unknown>; }; }; }).ash.ipcRenderer;
		return bridge.invoke('ash:workspace:context:read');
	});
	return parseWorkspace(value).folders[0]?.uri.fsPath;
}
