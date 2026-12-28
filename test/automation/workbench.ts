import type { Browser, ElectronApplication, Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { Editors } from './editors.js';
import { QuickAccess } from './quickaccess.js';
import { SettingsEditor } from './settings.js';
import { Terminal } from './terminal.js';
import { Dialogs } from './dialogs.js';
import { Search } from './search.js';
import { Menus } from './menus.js';
import { Git } from './git.js';
import type { PlaywrightTarget } from './testTarget.js';
import { installMainChannelTestClient } from './mainProcessIpc.js';
import { isAgentWindowMode, NATIVE_HOST_OPEN_AGENTS_WINDOW_CHANNEL, type AgentWindowMode } from '../../src/ash/platform/native/common/nativeHost.js';
import type { ISandboxGlobals } from '../../src/ash/base/parts/sandbox/electron-browser/sandboxTypes.js';

interface AgentWindowClose {
	readonly id: number;
	readonly pid: number;
	readonly visibleBefore: boolean;
	readonly observed: 'closed' | 'hide' | 'hidden';
	readonly elapsed: number;
}

/** Product-level automation surface for one Ash Workbench window. */
export class Workbench {
	readonly element: Locator;
	readonly editors: Editors;
	readonly quickaccess: QuickAccess;
	readonly settingsEditor: SettingsEditor;
	readonly terminal: Terminal;
	readonly dialogs: Dialogs;
	readonly search: Search;
	readonly menus: Menus;
	readonly git: Git;

	constructor(readonly page: Page) {
		this.element = page.locator('.ash-workbench');
		this.editors = new Editors(page);
		this.quickaccess = new QuickAccess(page);
		this.settingsEditor = new SettingsEditor(page, this.quickaccess);
		this.terminal = new Terminal(page);
		this.dialogs = new Dialogs(page);
		this.search = new Search(page);
		this.menus = new Menus(page);
		this.git = new Git(page, this.menus, this.settingsEditor);
	}

	async waitForReady(): Promise<void> {
		await waitForWindowLoad(this.page);
		await this.element.waitFor({ state: 'visible' });
		if (!await this.page.locator('.ash-sessions-window').isVisible()) {
			// Restored layouts can legitimately give the Panel or Auxiliary Bar
			// the content area. Module restoration above still owns readiness.
			if (await this.editors.element.isVisible()) await this.editors.waitForReady();
			else await this.page.locator('.ash-workbench-panel:visible, .ash-workbench-auxiliarybar:visible').first().waitFor({ state: 'visible' });
		}
		await this.waitForUiIdle();
	}

	/** Recreates the renderer realm; use the reloadWorkbench fixture for a normal close/reopen. */
	async reloadWindow(page: Page = this.page): Promise<void> {
		await page.reload();
		await waitForWindowLoad(page);
		if (new URL(page.url()).pathname.endsWith('/sessions.html')) {
			await page.locator('.ash-sessions-window[aria-busy="false"]').waitFor({ state: 'visible' });
		}
	}

	/** System appearance belongs to Main on Electron and media queries on Browser. */
	async setAppearance(application: Browser | ElectronApplication, colorScheme: 'light' | 'dark', page = this.page): Promise<void> {
		if ('windows' in application) {
			await application.evaluate(({ nativeTheme }, scheme) => { nativeTheme.themeSource = scheme; }, colorScheme);
		} else {
			await page.emulateMedia({ colorScheme });
		}
	}

	async openExplorer(): Promise<void> {
		const sidebar = this.page.locator('[data-part="sidebar"]');
		const explorer = this.page.locator('[data-part="activitybar"]').getByRole('tab', { name: 'Explorer', exact: true });
		if (await explorer.getAttribute('aria-selected') !== 'true' || !await sidebar.isVisible()) {
			await explorer.click();
		}
		await sidebar.waitFor({ state: 'visible' });
		await this.page.locator('[data-part="sidebar"] .ash-sidebar-title-label').getByText('Explorer', { exact: true }).waitFor({ state: 'visible' });
	}

	async reopenAgentsWindow(application: Browser | ElectronApplication, page: Page, action: 'restore' | 'titleBar' = 'restore', onWillOpen?: (close: AgentWindowClose) => void): Promise<Page> {
		if ('windows' in application) {
			// Persistence tests need a new document. A normal title bar reopen
			// can instead bring back the very same native window and renderer.
			const mode = action === 'restore' ? await page.locator('.ash-sessions-window').getAttribute('data-agent-window-mode') : null;
			const window = await application.browserWindow(page);
			let result: AgentWindowClose;
			try {
				result = await window.evaluate((window, action) => new Promise<AgentWindowClose>((resolve, reject) => {
					const before = { id: window.id, pid: window.webContents.getOSProcessId(), visibleBefore: window.isVisible() && !window.isMinimized() };
					const finish = (observed: AgentWindowClose['observed']) => {
						clearInterval(poll);
						window.off('closed', closed);
						window.off('hide', hide);
						resolve({ ...before, observed, elapsed: performance.now() - start });
					};
					const closed = () => finish('closed');
					let releasing = false;
					const check = (observed: 'hide' | 'hidden') => {
						if (!before.visibleBefore || releasing || window.isDestroyed() || window.isVisible()) return;
						if (action === 'titleBar') return finish(observed);
						releasing = true;
						window.close();
					};
					const hide = () => setImmediate(() => check('hide'));
					// An inactive macOS window can become hidden without emitting 'hide'.
					// A window that started hidden must still be destroyed by a real close.
					const poll = setInterval(() => {
						if (performance.now() - start < 30_000) return check('hidden');
						clearInterval(poll);
						window.off('closed', closed);
						window.off('hide', hide);
						reject(new Error('Timed out waiting for Agent window close'));
					}, 500);
					window.once('closed', closed);
					window.once('hide', hide);
					const start = performance.now();
					window.close();
				}), action);
				if (result.observed === 'closed' && !page.isClosed()) await page.waitForEvent('close');
			} finally {
				await window.dispose();
			}
			const source = this.page.isClosed() ? application.windows().find(candidate => !candidate.isClosed()) : this.page;
			if (!source) throw new Error('An open Ash window is required to reopen the Agent Window');
			onWillOpen?.(result);
			return new Workbench(source).openAgentsWindow('electron', isAgentWindowMode(mode) ? mode : undefined);
		}
		await this.reloadWindow(page);
		return page;
	}

	async openAgentsWindow(kind: PlaywrightTarget['kind'], mode?: AgentWindowMode): Promise<Page> {
		let page = this.page;
		if (kind === 'browser') {
			await Promise.all([
				page.waitForURL('**/sessions/sessions.html'),
				page.locator('[data-action-id="ash.code.open-sessions"] button').click(),
			]);
		} else {
			const existing = findAgentWindow(page);
			if (page === existing) return mode ? this.switchAgentWindowMode(mode) : page;
			const opened = existing ? Promise.resolve(existing) : page.context().waitForEvent('page');
			const opening = mode ? page.evaluate(async ({ channel, mode }) => {
				const { ash } = globalThis as unknown as { ash: ISandboxGlobals; };
				await ash.ipcRenderer.invoke(channel, { mode });
			}, { channel: NATIVE_HOST_OPEN_AGENTS_WINDOW_CHANNEL, mode }) : page.locator('[data-action-id="workbench.action.chat.openAgentsWindow.titleBar"] button').click();
			[page] = await Promise.all([opened, opening]);
		}
		await waitForWindowLoad(page);
		await page.locator('.ash-sessions-window[aria-busy="false"]').waitFor({ state: 'visible' });
		if (kind === 'browser' && mode === 'code') return new Workbench(page).switchAgentWindowMode(mode);
		return page;
	}

	async switchAgentWindowMode(mode: AgentWindowMode): Promise<Page> {
		const source = this.page;
		const button = source.locator('.ash-window-mode-control').getByRole('button', { name: mode === 'code' ? 'Code' : 'Ash', exact: true });
		await button.click();
		await expect(button).toHaveAttribute('aria-pressed', 'true');
		return source;
	}

	async waitForUiIdle(): Promise<void> {
		await this.page.evaluate(() => new Promise<void>(resolve => {
			requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
		}));
	}
}

function findAgentWindow(source: Page): Page | undefined {
	return source.context().pages().find(candidate => !candidate.isClosed() && new URL(candidate.url()).pathname.endsWith('/sessions/electron-browser/sessions.html'));
}

async function waitForWindowLoad(page: Page): Promise<void> {
	await page.waitForFunction(() => document.readyState === 'complete');
	await installMainChannelTestClient(page);
	// Host module evaluation awaits the owning Workbench's restoration promise.
	// Re-importing uses that same evaluation without creating another window.
	await page.evaluate(async () => {
		await Promise.all([...document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]')].map(script => import(script.src)));
	});
}
