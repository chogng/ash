import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { DeferredPromise } from '../../../base/common/async.js';
import { appServerDaemonExecutablePath } from '../../app-server-daemon/node/appServerDaemonPackage.js';
import type { DevelopmentEvent, DevelopmentLaunch } from '../../debug/common/extensionHostDebug.js';
import { validateDevelopmentEvent } from '../../debug/common/extensionHostDebugIpc.js';
import { ExtensionHostDebugServer } from '../../debug/electron-main/extensionHostDebugServer.js';
import type { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';

export type ExtensionDevelopmentEnvironment = Pick<IEnvironmentMainService, 'appRoot' | 'isBuilt'>;

/** One isolated Electron instance per owner, project and window target. A second
 * session reuses the instance but keeps its own debug console and stop action. */
export class ExtensionDevelopmentWindow {
	private readonly listeners = new Map<string, (event: DevelopmentEvent) => void>();
	private readonly closed = new DeferredPromise<void>();
	readonly whenClosed = this.closed.p;
	private starting?: Promise<void>;
	private child?: ChildProcess;
	private closing = false;

	readonly debug: ExtensionHostDebugServer;

	constructor(
		readonly owner: number,
		private readonly project: DevelopmentLaunch,
		private readonly environment?: ExtensionDevelopmentEnvironment,
	) {
		this.debug = new ExtensionHostDebugServer(join(project.root, project.path), (kind, message) => this.report(kind, message));
	}

	matches(owner: number, project: DevelopmentLaunch): boolean {
		return !this.closing && this.owner === owner && this.project.root === project.root
			&& this.project.path === project.path && this.project.target === project.target;
	}

	hasSession(id: string): boolean { return this.listeners.has(id); }

	async open(id: string, report: (event: DevelopmentEvent) => void): Promise<void> {
		if (this.closing || this.listeners.has(id)) throw new Error('Invalid extension development session');
		this.listeners.set(id, report);
		const reuse = !!this.starting;
		await (this.starting ??= this.start().catch(error => {
			this.closing = true;
			this.listeners.clear();
			this.closed.complete();
			throw error;
		}));
		if (reuse && this.listeners.has(id) && this.child?.connected) {
			this.child.send({ reload: this.project.id }, () => { /* Exit is handled by the process owner. */ });
		}
	}

	async close(id?: string): Promise<void> {
		if (id === undefined) this.listeners.clear();
		else this.listeners.delete(id);
		if (this.listeners.size) return;
		if (!this.closing) {
			this.closing = true;
			this.debug.close();
			if (this.child?.connected) this.child.disconnect();
		}
		await this.whenClosed;
	}

	private report(kind: DevelopmentEvent['kind'], message: string): void {
		for (const [id, listener] of this.listeners) listener({ id, kind, message });
	}

	private async resolveEnvironment(): Promise<ExtensionDevelopmentEnvironment> {
		if (this.environment) return this.environment;
		const { app } = await import('electron');
		return { appRoot: app.getAppPath(), isBuilt: app.isPackaged };
	}

	private async start(): Promise<void> {
		const environment = await this.resolveEnvironment();
		const launch = this.project;
		const directory = await mkdtemp(join(tmpdir(), 'ash-extension-'));
		const profile = join(directory, 'profile');
		const args = [
			...(environment.isBuilt ? [] : [environment.appRoot]),
			'--user-data-dir=' + join(directory, 'data'), '--use-inmemory-secretstorage',
			...(launch.target === 'agents' ? ['--agents-window'] : []),
			'--folder=' + launch.root,
		];
		const env: NodeJS.ProcessEnv = {
			...process.env, ASH_HOME: profile, ASH_INSTALLATION_REGISTRY: join(directory, 'installation-registry'),
			ASH_EXTENSION_DEVELOPMENT: JSON.stringify(launch),
		};
		delete env.ASH_PROFILE_ROOT;
		delete env.ASH_DEV_AGENTS_WINDOW;
		delete env.ASH_DEV_LAUNCHER;
		delete env.ELECTRON_RUN_AS_NODE;
		let child: ChildProcess;
		try {
			env.ASH_EXTENSION_DEBUG_PIPE = await this.debug.listen(directory);
			if (this.closing) throw new Error('Development window closed during startup');
			this.child = child = spawn(process.execPath, args, { env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
		} catch (error) {
			this.debug.close();
			await rm(directory, { recursive: true, force: true });
			throw error;
		}
		child.on('message', value => {
			let event: DevelopmentEvent;
			try { event = validateDevelopmentEvent(value); } catch { return; }
			if (event.id === launch.id && (event.kind === 'output' || event.kind === 'error')) this.report(event.kind, event.message);
		});
		// A managed daemon can inherit a stdio pipe. Waiting for 'close' before
		// stopping that daemon would leave both sides waiting for each other.
		child.once('exit', code => {
			this.closing = true;
			this.debug.close();
			this.report('exit', String(code ?? ''));
			this.listeners.clear();
			void this.cleanup(environment, directory, profile).finally(() => this.closed.complete());
		});
		await new Promise<void>((resolve, reject) => {
			child.once('spawn', resolve);
			child.once('error', reject);
		}).catch(async error => {
			this.debug.close();
			await rm(directory, { recursive: true, force: true });
			throw error;
		});
	}

	private async cleanup(environment: ExtensionDevelopmentEnvironment, directory: string, profile: string): Promise<void> {
		try {
			const daemon = appServerDaemonExecutablePath({ appPath: environment.appRoot, platform: process.platform, isPackaged: environment.isBuilt, resourcesPath: process.resourcesPath });
			await promisify(execFile)(daemon, ['stop'], { env: { ...process.env, ASH_HOME: profile }, windowsHide: true, timeout: 30000 });
			await rm(directory, { recursive: true, force: true, maxRetries: 3 });
		} catch (error) {
			console.error('Could not retire extension development profile', directory, error);
		}
	}
}
