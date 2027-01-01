import { expect, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { developmentAshPackagePath } from '../../../../build/desktop/runtimeStore.js';
import { createTestEnvironment } from '../../../automation/testEnvironment.js';
import type { PlaywrightApplication } from '../../../automation/playwrightDriver.js';
import type { WebLaunchResult } from '../../../automation/playwrightWeb.js';
import type { Workbench } from '../../../automation/workbench.js';
import { AppServerProtocolClient } from '../../../../src/ash/platform/agentHost/browser/appServerProtocolClient.js';
import { AppServerCanvasTasks } from '../../../../src/ash/platform/artifactCatalog/node/appServerCanvasTasks.js';
import { ChildProcessJsonlTransport } from '../../../../src/ash/platform/agentHost/node/childProcessJsonlTransport.js';
import { createAppServerDaemonLauncher } from '../../../../src/ash/platform/app-server-daemon/electron-main/appServerDaemonLauncher.js';
import { decodeWebSessionInfo } from '../../../../.build/protocol/typescript/WebProtocolDecoder.js';
import { WEB_APP_SERVER_CONNECT_EVENT, WEB_APP_SERVER_CONNECTED_EVENT, WEB_APP_SERVER_DISCONNECT_EVENT, WEB_APP_SERVER_FRAME_EVENT, WEB_APP_SERVER_CLOSED_EVENT, WEB_APP_SERVER_PROTOCOL_VERSION } from '../../../../src/ash/platform/agentHost/common/appServerTransport.js';

// The sidebar offers Delete. The legacy Code command also archives its sessions.
export async function bindCodeProjectRemoval(application: PlaywrightApplication, projectId: string): Promise<(page: Page) => Promise<void>> {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const profile = await application.evaluate(() => process.env.ASH_HOME!);
	await writeFile(join(profile, 'keybindings.json'), JSON.stringify([
		{ key: 'ctrl+alt+shift+f9', command: 'projects.removeCode', args: projectId },
	]), { flag: 'wx' });
	return page => page.keyboard.press('Control+Alt+Shift+F9');
}

export async function pinSidebarProject(page: Page, projectId: string, locale = 'en'): Promise<void> {
	await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
	const card = page.locator(`.ash-projects-view [data-project-id="${projectId}"]`);
	await card.hover();
	await card.getByRole('button', { name: locale === 'zh-CN' ? '置顶项目' : 'Pin project', exact: true }).click();
	await expect(page.locator(`.ash-sessions-list:visible [data-project-id="${projectId}"]`)).toHaveAttribute('data-parent-section', 'pinned');
}

export async function enableFixtureModel(workbench: Workbench, model: { provider: string; model: string; }, locale: string): Promise<void> {
	await workbench.settingsEditor.openUserSettingsUI();
	await workbench.settingsEditor.selectGroup('agents');
	await workbench.settingsEditor.selectCategory('models');
	await workbench.page.getByPlaceholder(locale === 'zh-CN' ? '搜索模型名称或 ID' : 'Search model name or ID').fill(model.model);
	const row = `models.catalog.${encodeURIComponent(model.provider)}/${encodeURIComponent(model.model)}`;
	const enabled = workbench.page.locator(`[data-settings-tree-item-id="${row}"]`).getByRole('switch');
	if (!await enabled.isChecked()) await enabled.press('Space');
	await expect(enabled).toBeChecked();
	await workbench.page.locator('.ash-modal-editor-close').click();
}

// Each scenario shares its product's real profile daemon. This extra connection
// seeds durable facts through the public API and is released before fixture cleanup.
export async function connectProfile(application: PlaywrightApplication, web: WebLaunchResult | undefined, workspaceRoot: string, source: Page, options: { readonly directoryGrantsHost?: boolean; readonly profileRoot?: string; readonly artifactTasks?: (message: string, error: unknown) => void; } = {}): Promise<{ client: AppServerProtocolClient; tasks?: AppServerCanvasTasks; launcher?: ReturnType<typeof createAppServerDaemonLauncher>['launcher']; close(): Promise<void>; }> {
	if (web && (options.profileRoot || options.artifactTasks)) throw new Error('A browser fixture cannot override its authenticated profile');
	if (web && !options.directoryGrantsHost) {
		// Browser authentication and socket upgrades require the exact Origin. Keep
		// this fixture's independent connection in the real browser realm.
		const session = decodeWebSessionInfo(await source.evaluate(async ({ endpoint, token }) => {
			const response = await fetch(new URL('/ash/session', endpoint), { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: '', signal: AbortSignal.timeout(10_000) });
			if (!response.ok) throw new Error(`Fixture authentication failed: ${response.status}`);
			return response.json();
		}, web.connection));
		const listeners = new Map<string, Set<(payload: unknown) => void>>();
		const emit = (event: string, payload: unknown): void => { for (const listener of listeners.get(event) ?? []) listener(payload); };
		let active = true;
		// The binding follows the fixture page lifetime; close clears all transport listeners.
		await source.exposeBinding('agenthostSessionFixtureFrame', (_, payload: { frame?: string; closed?: boolean; }) => {
			if (!active) return;
			if (payload.frame !== undefined) emit(WEB_APP_SERVER_FRAME_EVENT, { frame: payload.frame });
			else if (payload.closed) emit(WEB_APP_SERVER_CLOSED_EVENT, { message: 'Session fixture socket closed' });
		});
		const client = new AppServerProtocolClient({
			on(event, listener) { let group = listeners.get(event); if (!group) listeners.set(event, group = new Set()); group.add(listener); },
			off(event, listener) { listeners.get(event)?.delete(listener); },
			send(event, payload) {
				if (event === WEB_APP_SERVER_CONNECT_EVENT) {
					void source.evaluate(async ({ endpoint, token }) => {
						const url = new URL('/ash/app-server', endpoint); url.protocol = 'ws:';
						const socket = new WebSocket(url, `ash-session.${token}`);
						const fixture = window as Window & { agenthostSessionFixtureSocket?: WebSocket; agenthostSessionFixtureFrame?: (payload: { frame?: string; closed?: boolean; }) => Promise<void>; };
						const receive = fixture.agenthostSessionFixtureFrame;
						if (!receive) throw new Error('Session fixture binding is missing');
						fixture.agenthostSessionFixtureSocket = socket;
						socket.addEventListener('message', event => { if (typeof event.data === 'string') void receive({ frame: event.data }); });
						socket.addEventListener('close', () => { void receive({ closed: true }); });
						await new Promise<void>((resolve, reject) => { socket.addEventListener('open', () => resolve(), { once: true }); socket.addEventListener('error', () => reject(new Error('Session fixture socket failed')), { once: true }); });
					}, { endpoint: web.connection.endpoint, token: session.token }).then(() => emit(WEB_APP_SERVER_CONNECTED_EVENT, { protocolVersion: WEB_APP_SERVER_PROTOCOL_VERSION, workspaceId: session.workspaceId, workspaceRoot: session.workspaceRoot }), error => emit(WEB_APP_SERVER_CLOSED_EVENT, { message: String(error) }));
				} else if (event === WEB_APP_SERVER_FRAME_EVENT) {
					void source.evaluate(frame => (window as Window & { agenthostSessionFixtureSocket?: WebSocket; }).agenthostSessionFixtureSocket!.send(frame), (payload as { frame: string; }).frame).catch(error => emit(WEB_APP_SERVER_CLOSED_EVENT, { message: String(error) }));
				} else if (event !== WEB_APP_SERVER_DISCONNECT_EVENT) { throw new Error(`Unexpected session fixture event ${event}`); }
			},
		});
		const close = async (): Promise<void> => {
			active = false; client.dispose(); listeners.clear();
			if (!source.isClosed()) await source.evaluate(() => {
				const fixture = window as Window & { agenthostSessionFixtureSocket?: WebSocket; };
				fixture.agenthostSessionFixtureSocket?.close(); delete fixture.agenthostSessionFixtureSocket;
			});
		};
		try { await client.connect(); } catch (error) { await close(); throw error; }
		return { client, close };
	}
	if (!web && !('evaluate' in application)) throw new Error('Expected an Electron profile');
	// Directory grants belong to a trusted host. Web fixtures seed them through
	// Node's local stdio connection; the browser connection keeps its usual rights.
	const webPackage = web ? developmentAshPackagePath(resolve(import.meta.dirname, '../../../..'), 'packaged-node') : undefined;
	const host = web ? {
		appPath: webPackage!, resourcesPath: webPackage!, electronExecutable: process.execPath,
		isPackaged: true,
		profileRoot: web.profileDirectory, sourceEnvironment: { ...createTestEnvironment(web.profileDirectory, process.env), ASH_PRODUCT_SERVICES_PATH: join(web.profileDirectory, 'product-services.json') },
	} : await (application as Extract<PlaywrightApplication, { evaluate: unknown; }>).evaluate(({ app }) => ({
		appPath: app.getAppPath(), resourcesPath: process.resourcesPath, electronExecutable: process.execPath,
		isPackaged: app.isPackaged,
		profileRoot: process.env.ASH_HOME!,
		sourceEnvironment: {
			PATH: process.env.PATH,
			HOME: process.env.HOME,
			SystemRoot: process.env.SystemRoot,
			// Automatic Git discovery uses trusted installation roots, rather than PATH.
			ProgramW6432: process.env.ProgramW6432,
			ProgramFiles: process.env.ProgramFiles,
			'ProgramFiles(x86)': process.env['ProgramFiles(x86)'],
			LOCALAPPDATA: process.env.LOCALAPPDATA,
			ASH_RG_PATH: process.env.ASH_RG_PATH,
			ASH_PRODUCT_SERVICES_PATH: process.env.ASH_PRODUCT_SERVICES_PATH,
			ASH_USE_INMEMORY_SECRETSTORAGE: process.env.ASH_USE_INMEMORY_SECRETSTORAGE,
			// Select the running Desktop's backend, including its development generation.
			ASH_RENDERER_URL: process.env.ASH_RENDERER_URL,
			ASH_DEV_APP_SERVER_RELOAD: process.env.ASH_DEV_APP_SERVER_RELOAD,
			ASH_DEV_APP_SERVER_GENERATION: process.env.ASH_DEV_APP_SERVER_GENERATION,
			ASH_DEV_SUBSECOND: process.env.ASH_DEV_SUBSECOND,
		},
	}));
	const { launcher } = createAppServerDaemonLauncher({ ...host, profileRoot: options.profileRoot ?? host.profileRoot, packageLocation: { appPath: host.appPath, resourcesPath: host.resourcesPath, isPackaged: host.isPackaged, platform: process.platform }, workspaceRoot, role: options.directoryGrantsHost ? 'workbench' : 'agents' });
	if (options.artifactTasks) {
		try {
			const connection = await AppServerCanvasTasks.connect(launcher, host.profileRoot, options.artifactTasks);
			return {
				client: connection.client, launcher, tasks: connection.tasks,
				async close() {
					try { await connection.close(); } finally { launcher.dispose(); }
				},
			};
		} catch (error) {
			launcher.dispose();
			throw error;
		}
	}
	let frames: ChildProcessJsonlTransport | undefined;
	let client: AppServerProtocolClient | undefined;
	let incoming: { dispose(): void; } | undefined;
	let closed: { dispose(): void; } | undefined;
	const close = async (): Promise<void> => {
		client?.dispose(); incoming?.dispose(); closed?.dispose();
		try { await frames?.close(); } finally { launcher.dispose(); }
	};
	try {
		await launcher.validate();
		frames = new ChildProcessJsonlTransport(launcher.launch());
		const listeners = new Map<string, Set<(payload: unknown) => void>>();
		const emit = (event: string, payload: unknown): void => { for (const listener of listeners.get(event) ?? []) listener(payload); };
		incoming = frames.onFrame(frame => emit(WEB_APP_SERVER_FRAME_EVENT, { frame }));
		closed = frames.onClose(error => emit(WEB_APP_SERVER_CLOSED_EVENT, { message: frames?.diagnostics() || error.message }));
		client = new AppServerProtocolClient({
			on(event, listener) { let group = listeners.get(event); if (!group) listeners.set(event, group = new Set()); group.add(listener); },
			off(event, listener) { listeners.get(event)?.delete(listener); },
			send(event, payload) {
				if (event === WEB_APP_SERVER_CONNECT_EVENT) emit(WEB_APP_SERVER_CONNECTED_EVENT, { protocolVersion: WEB_APP_SERVER_PROTOCOL_VERSION, workspaceId: 'session-fixture', workspaceRoot });
				else if (event === WEB_APP_SERVER_FRAME_EVENT) { void frames!.send((payload as { frame: string; }).frame); }
				else if (event !== WEB_APP_SERVER_DISCONNECT_EVENT) throw new Error(`Unexpected session fixture event ${event}`);
			},
		}, { capabilities: options.directoryGrantsHost ? { directoryGrantsHost: { version: 1 } } : {} });
		await client.connect();
		return { client, launcher, close };
	} catch (error) { await close(); throw error; }
}
