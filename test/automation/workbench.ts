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

	async reopenAgentsWindow(application: Browser | ElectronApplication, page: Page): Promise<Page> {
		if ('windows' in application) {
			// Desktop persistence joins the real close handshake; CDP page.reload
			// destroys the renderer before its asynchronous shutdown can finish.
			const mode = await page.locator('.ash-sessions-window').getAttribute('data-agent-window-mode');
			const window = await application.browserWindow(page);
			const closed = page.waitForEvent('close');
			await window.evaluate(window => window.close());
			await closed;
			const source = this.page.isClosed() ? application.windows().find(candidate => !candidate.isClosed()) : this.page;
			if (!source) throw new Error('An open Ash window is required to reopen the Agent Window');
			return new Workbench(source).openAgentsWindow('electron', isAgentWindowMode(mode) ? mode : 'chat');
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
			const existing = await findAgentWindow(page, mode ?? 'chat');
			if (page === existing) return page;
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
		const button = source.locator('.ash-window-mode-control').getByRole('button', { name: mode === 'code' ? /^(Code|代码)$/u : /^(Chat|聊天) \/ Agents$/u });
		const role = await source.locator('.ash-sessions-window').getAttribute('data-agent-window-mode');
		if (!isAgentWindowMode(role) || role === mode) {
			await button.click();
			await expect(button).toHaveAttribute('aria-pressed', 'true');
			return source;
		}
		const existing = await findAgentWindow(source, mode);
		const [target] = await Promise.all([existing ? Promise.resolve(existing) : source.context().waitForEvent('page'), button.click()]);
		await waitForWindowLoad(target);
		await target.locator(`.ash-sessions-window[data-agent-window-mode="${mode}"][aria-busy="false"]`).waitFor({ state: 'visible' });
		return target;
	}

	async waitForUiIdle(): Promise<void> {
		await this.page.evaluate(() => new Promise<void>(resolve => {
			requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
		}));
	}
}

async function findAgentWindow(source: Page, mode: AgentWindowMode): Promise<Page | undefined> {
	const pages = source.context().pages().filter(candidate => !candidate.isClosed() && new URL(candidate.url()).pathname.endsWith('/sessions/electron-browser/sessions.html'));
	for (const candidate of pages) {
		if (await candidate.locator(`.ash-sessions-window[data-agent-window-mode="${mode}"]`).count()) return candidate;
	}
	return undefined;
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
