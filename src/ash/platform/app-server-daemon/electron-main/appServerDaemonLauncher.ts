import { type ChildProcessWithoutNullStreams, spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { AbstractDisposable, type IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { buildAppServerEnvironment, isAllowedAppServerEnvironmentKey, type AppServerHostPlatform } from '../../agentHost/common/appServerEnvironment.js';
import type { IAppServerProcessLauncher } from '../../agentHost/electron-main/appServerProcessLauncher.js';
import { LOCAL_APP_SERVER_INITIALIZE_TIMEOUT_MS } from '../../agentHost/common/appServerTransport.js';
import { appServerDaemonExecutablePath, appServerExecutablePath, developmentAppServerGenerationPath, packagedAppServerDaemonSha256, packagedAppServerSha256, type AppServerDaemonPackageLocation } from '../node/appServerDaemonPackage.js';
import { readDevelopmentAppServerGenerationSync } from '../node/developmentAppServerGeneration.js';
import { acquireDevelopmentAppServerRuntime, type IDevelopmentAppServerRuntime } from './developmentAppServerRuntime.js';
import { ChildProcessJsonlTransport } from '../../agentHost/node/childProcessJsonlTransport.js';
import type { IAppServerByteTransport } from '../../agentHost/common/appServerTransport.js';

type AppServerDaemonConnectionOptions = {
	readonly packageLocation: AppServerDaemonPackageLocation;
	readonly sourceEnvironment: Readonly<Record<string, string | undefined>>;
	readonly profileRoot: string;
	readonly electronExecutable: string;
	readonly role: 'workbench' | 'agents';
	readonly workspaceRoot?: string;
};

/** Creates a connection carrier; stopping it leaves the profile's shared backend running. */
export function createAppServerDaemonLauncher(options: AppServerDaemonConnectionOptions): { readonly launcher: AppServerDaemonLauncher; readonly generationFile: string | undefined; } {
	const { packageLocation, sourceEnvironment } = options;
	const reloadBackend = sourceEnvironment.ASH_DEV_APP_SERVER_RELOAD === '1';
	const subsecond = !packageLocation.isPackaged && packageLocation.platform === 'darwin' && reloadBackend
		&& sourceEnvironment.ASH_DEV_SUBSECOND === '1' && sourceEnvironment.ASH_DEV_APP_SERVER_GENERATION !== undefined;
	const generationFile = !packageLocation.isPackaged && (reloadBackend || sourceEnvironment.ASH_RENDERER_URL !== undefined)
		? sourceEnvironment.ASH_DEV_APP_SERVER_GENERATION ?? developmentAppServerGenerationPath(packageLocation.appPath)
		: undefined;
	if (generationFile && !isAbsolute(generationFile)) throw new Error('Development generation path must be absolute');
	const developmentRuntime = generationFile ? readDevelopmentAppServerGenerationSync(generationFile) : undefined;
	if (generationFile && !developmentRuntime) throw new Error('Development runtime is not prepared. Run pnpm prepare:backend.');
	const backendSha256 = packagedAppServerSha256(packageLocation);
	const productEnvironment: Record<string, string> = {
		ASH_ELECTRON_RUN_AS_NODE_PATH: options.electronExecutable,
		ASH_APP_SERVER_PATH: developmentRuntime ? join(developmentRuntime, 'bin', packageLocation.platform === 'win32' ? 'ash-app-server.exe' : 'ash-app-server') : appServerExecutablePath(packageLocation),
		ASH_HOME: options.profileRoot,
		ASH_USE_DEVELOPMENT_SECRETSTORAGE: packageLocation.isPackaged ? '0' : '1',
	};
	if (developmentRuntime) productEnvironment.ASH_DEV_RUNTIME_ROOT = developmentRuntime;
	for (const key of ['ASH_RG_PATH', 'ASH_SSH_PATH', 'ASH_PRODUCT_SERVICES_PATH'] as const) {
		const value = sourceEnvironment[key];
		if (value) {
			productEnvironment[key] = value;
		}
	}
	if (backendSha256) {
		productEnvironment.ASH_APP_SERVER_SHA256 = backendSha256;
	}
	if (options.workspaceRoot !== undefined) {
		productEnvironment.ASH_WORKSPACE_ROOT = options.workspaceRoot;
		productEnvironment.ASH_DIR_GRANT_SOURCE = 'userConfig';
	}
	if (options.role !== 'workbench') {
		productEnvironment.ASH_APP_SERVER_CONNECTION_ROLE = options.role;
	}
	let hostPlatform: AppServerHostPlatform;
	switch (packageLocation.platform) {
		case 'win32': hostPlatform = 'windows'; break;
		case 'darwin': hostPlatform = 'macos'; break;
		case 'linux': hostPlatform = 'linux'; break;
		default: throw new Error(`Unsupported App Server host platform: ${packageLocation.platform}`);
	}
	const environment = { ...buildAppServerEnvironment(sourceEnvironment, hostPlatform, productEnvironment, 'desktop') };
	if (options.role === 'workbench') delete environment.ASH_APP_SERVER_CONNECTION_ROLE;
	return {
		launcher: new AppServerDaemonLauncher({
			// The prepared command carrier is outside the collected generation tree. It
			// acquires a lease before any generation executable becomes a launch target.
			executable: appServerDaemonExecutablePath(packageLocation),
			generationFile,
			expectedSha256: packagedAppServerDaemonSha256(packageLocation),
			// The opt-in launcher starts Subsecond before the first connection. Full
			// publications still select their daemon explicitly through the reloader.
			args: [packageLocation.isPackaged || subsecond ? 'connect' : 'connect-selected'],
			environment,
		}),
		// Frontend-only development still selects live extension sources, while the
		// profile reloader is installed only when Rust rebuilds are being watched.
		generationFile: reloadBackend ? generationFile : undefined,
	};
}

interface SpawnAppServerDaemonOptions {
	readonly environment: Readonly<Record<string, string>>;
}

type SpawnAppServerDaemon = (executable: string, args: readonly string[], options: SpawnAppServerDaemonOptions) => ChildProcessWithoutNullStreams;

interface AppServerDaemonLauncherOptions {
	readonly executable: string;
	readonly args: readonly string[];
	readonly environment: Readonly<Record<string, string>>;
	readonly spawnProcess?: SpawnAppServerDaemon;
	readonly fileExists?: (path: string) => boolean;
	readonly expectedSha256?: string;
	readonly fileSha256?: (path: string) => Promise<string>;
	readonly generationFile?: string;
}

/** Launches the packaged daemon command used by the Desktop connection. */
export class AppServerDaemonLauncher extends AbstractDisposable implements IAppServerProcessLauncher {
	readonly initializeTimeoutMs = LOCAL_APP_SERVER_INITIALIZE_TIMEOUT_MS;
	private readonly spawnProcess: SpawnAppServerDaemon;
	private readonly fileExists: (path: string) => boolean;
	private readonly fileSha256: (path: string) => Promise<string>;
	private environmentValue: Readonly<Record<string, string>>;
	private developmentStartupBarrier?: () => Promise<void>;
	private ownedDevelopmentRuntime?: IDevelopmentAppServerRuntime;
	private developmentRuntime?: IDevelopmentAppServerRuntime;

	constructor(readonly options: AppServerDaemonLauncherOptions) {
		super();
		validateExecutable(options.executable);
		if (options.expectedSha256 !== undefined && !/^[a-f0-9]{64}$/.test(options.expectedSha256)) throw new Error('App Server executable digest must be a SHA-256 hex string');
		this.validateEnvironment(options.environment);
		this.spawnProcess = options.spawnProcess ?? defaultSpawn;
		this.fileExists = options.fileExists ?? existsSync;
		this.fileSha256 = options.fileSha256 ?? sha256File;
		this.environmentValue = options.environment;
	}

	get description(): string {
		return this.executable;
	}

	get executable(): string {
		const runtime = this.developmentRuntime?.runtime;
		return runtime ? join(runtime, 'bin', process.platform === 'win32' ? 'ash-app-server-daemon.exe' : 'ash-app-server-daemon') : this.options.executable;
	}

	get environment(): Readonly<Record<string, string>> {
		return this.environmentValue;
	}

	/** Selects the immutable authority scope used by the next launched connection. */
	replaceEnvironment(environment: Readonly<Record<string, string>>): void {
		this.validateEnvironment(environment);
		this.environmentValue = environment;
	}

	async validate(): Promise<void> {
		this.assertNotDisposed();
		if (this.developmentStartupBarrier) {
			await this.developmentStartupBarrier();
		} else if (this.options.generationFile && (
			!this.developmentRuntime || this.developmentRuntime.runtime !== readDevelopmentAppServerGenerationSync(this.options.generationFile)
		)) {
			// Another Desktop instance can adopt a publication even when this window
			// is not watching Rust builds. Reconnecting with its old lease would
			// replace the shared profile daemon and disconnect the newer window.
			const lease = await this.acquireDevelopmentRuntime();
			if (this.isDisposed) { lease.dispose(); this.assertNotDisposed(); }
			const previous = this.ownedDevelopmentRuntime;
			try { this.selectDevelopmentRuntime(lease); }
			catch (error) { lease.dispose(); throw error; }
			this.ownedDevelopmentRuntime = lease;
			previous?.dispose();
		}
		this.developmentRuntime?.assertActive();
		await this.validateBinary(this.executable, this.options.expectedSha256);
	}

	private async validateBinary(executable: string, expectedSha256: string | undefined): Promise<void> {
		if (!this.fileExists(executable)) throw new Error(`Packaged Ash binary is missing: ${executable}`);
		if (expectedSha256 !== undefined) {
			const actual = await this.fileSha256(executable);
			if (actual !== expectedSha256) throw new Error(`Packaged Ash binary failed integrity validation: ${executable}`);
		}
	}

	acquireDevelopmentRuntime(): Promise<IDevelopmentAppServerRuntime> {
		if (!this.options.generationFile) throw new Error('Development generation path is required');
		return acquireDevelopmentAppServerRuntime(this.options.executable, this.options.generationFile, this.environmentValue);
	}

	/** The caller owns the lease and keeps it until every connection adopts its replacement. */
	selectDevelopmentRuntime(lease: IDevelopmentAppServerRuntime): void {
		lease.assertActive();
		this.developmentRuntime = lease;
		this.replaceEnvironment({ ...this.environmentValue, ASH_DEV_RUNTIME_ROOT: lease.runtime, ASH_APP_SERVER_PATH: join(lease.runtime, 'bin', process.platform === 'win32' ? 'ash-app-server.exe' : 'ash-app-server') });
	}

	/** Gates connection startup while the profile-wide development daemon is restarting. */
	setDevelopmentStartupBarrier(barrier: () => Promise<void>): IDisposable {
		this.developmentStartupBarrier = barrier;
		return toDisposable(() => { this.developmentStartupBarrier = undefined; });
	}

	launch(): ChildProcessWithoutNullStreams {
		this.assertNotDisposed();
		this.developmentRuntime?.assertActive();
		// Each process gets its own lineage before Renderer acquisition, including precreated carriers.
		const environment = { ...this.environmentValue };
		delete environment.ASH_DESKTOP_STARTUP_TRACE_ID;
		delete environment.ASH_DESKTOP_STARTUP_TRACE_CARRIER_PID;
		if (environment.ASH_DESKTOP_STARTUP_TRACE === '1') environment.ASH_DESKTOP_STARTUP_TRACE_ID = randomUUID();
		return this.spawnProcess(this.executable, this.options.args, { environment });
	}

	/** Borrow the selected runtime without running a lifecycle command or adopting a new generation. */
	async attachWeb(workspaceRoot: string, assets: string, signal: AbortSignal): Promise<ChildProcessWithoutNullStreams> {
		this.assertNotDisposed();
		const environment = this.environmentValue;
		const executable = environment.ASH_APP_SERVER_PATH;
		validateExecutable(executable);
		await this.validateBinary(executable, environment.ASH_APP_SERVER_SHA256);
		signal.throwIfAborted();
		this.assertNotDisposed();
		this.developmentRuntime?.assertActive();
		if (environment !== this.environmentValue) throw new Error('App Server environment changed');
		return this.spawnProcess(executable, ['--web', '--attach', '--assets', assets], {
			environment: { ...environment, ASH_WORKSPACE_ROOT: workspaceRoot },
		});
	}

	/** Let a cancelled window's command release daemon operation locks before exiting. */
	public openTransport(): Promise<IAppServerByteTransport> {
		return Promise.resolve(new ChildProcessJsonlTransport(this.launch(), { stdoutMode: 'bytes', closeMode: 'stdin' }));
	}

	/** The daemon owns endpoint layout. Read its diagnostic location without starting a backend. */
	async getLogPath(): Promise<string> {
		await this.validate();
		const { stdout } = await promisify(execFile)(this.executable, ['version'], {
			env: { ...this.environmentValue }, timeout: 5_000, maxBuffer: 64 * 1024, windowsHide: true,
		});
		const value: unknown = JSON.parse(stdout);
		if (!value || typeof value !== 'object' || !('logPath' in value) || typeof value.logPath !== 'string' || !isAbsolute(value.logPath)) {
			throw new TypeError('Invalid daemon log location');
		}
		return value.logPath;
	}

	/** Restarts the managed process, independently of the renderer carrier leases. */
	async restart(): Promise<void> {
		await this.validate();
		const command = this.options.generationFile || this.options.args[0] === 'connect-selected' ? 'restart-selected' : 'restart';
		await promisify(execFile)(this.executable, [command], {
			env: { ...this.environmentValue }, timeout: LOCAL_APP_SERVER_INITIALIZE_TIMEOUT_MS, maxBuffer: 64 * 1024, windowsHide: true,
		});
	}

	/** Identifies the managed process without opening an App Server protocol connection. */
	async diagnosticPid(): Promise<number> {
		await this.validate();
		const { stdout } = await promisify(execFile)(this.executable, ['diagnostic-target'], {
			env: { ...this.environmentValue }, timeout: 5_000, maxBuffer: 8 * 1024, windowsHide: true,
		});
		const value: unknown = JSON.parse(stdout);
		if (!value || typeof value !== 'object' || !('pid' in value) || typeof value.pid !== 'number'
			|| !Number.isInteger(value.pid) || value.pid < 1 || value.pid > 0xffff_ffff) {
			throw new TypeError('Invalid App Server diagnostic PID');
		}
		return value.pid;
	}

	/** The daemon resolves and watches the target and owns the profiler's private console. */
	launchProfiler(profiler: string, output: string): ChildProcessWithoutNullStreams {
		this.assertNotDisposed();
		return spawn(this.executable, ['profile-process', profiler, output], {
			env: { ...this.environmentValue }, stdio: 'pipe', windowsHide: true,
		});
	}

	protected override disposeCore(): void {
		this.ownedDevelopmentRuntime?.dispose();
	}

	private validateEnvironment(environment: Readonly<Record<string, string>>): void {
		for (const key of Object.keys(environment)) {
			if (!isAllowedAppServerEnvironmentKey(key)) throw new Error(`App Server environment variable is not allowed: ${key}`);
		}
	}
}

function sha256File(path: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const digest = createHash('sha256');
		const stream = createReadStream(path);
		stream.on('data', chunk => digest.update(chunk));
		stream.on('error', reject);
		stream.on('end', () => resolve(digest.digest('hex')));
	});
}

function validateExecutable(executable: string): void {
	if (!isAbsolute(executable)) throw new Error('App Server executable path must be absolute');
}

function defaultSpawn(executable: string, args: readonly string[], options: SpawnAppServerDaemonOptions): ChildProcessWithoutNullStreams {
	return spawn(executable, [...args], { env: { ...options.environment }, shell: false, stdio: 'pipe' });
}
