import { release } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { URI } from '../../../base/common/uri.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { parseMainProcessArgv } from '../node/argvHelper.js';
import { developmentArtifactsPath } from '../node/developmentArtifacts.js';

export type RendererEntryKind = 'workbench' | 'sessions' | 'remoteRuntimeInstall' | 'screenshot';

export interface IRendererEntry {
	readonly file: string;
	readonly url: string;
	readonly useDevelopmentUrl: boolean;
}

export interface ISandboxWebPreferences {
	readonly contextIsolation: true;
	readonly nodeIntegration: false;
	readonly sandbox: true;
	readonly v8CacheOptions: 'bypassHeatCheck';
	readonly preload: string;
	readonly additionalArguments: string[];
}

export interface IEnvironmentMainService {
	readonly _serviceBrand: undefined;
	readonly appRoot: string;
	readonly isBuilt: boolean;
	readonly userDataPath: string;
	readonly profileRoot: string;
	readonly rendererRoot: string;
	readonly userHome: string;
	readonly globalStorageHome: string;
	readonly stateResource: URI;
	readonly argvResource: URI;
	readonly themesHome: string;
	readonly logsHome: string;
	readonly sessionDataPath: string;
	readonly codeCachePath: string;
	readonly remoteRuntimeDownloadsPath: string;
	readonly mainOutputPath: string;
	readonly utilityOutputPath: string;
	readonly shellCommandInstallerDirectory: string;
	readonly developmentLauncher: boolean;
	readonly urlProtocol: string;
	readonly isPortable: boolean;
	shellLaunchArguments(): string[];
	parseMainProcessArguments(argv: readonly string[]): string[];
	resolvePreloadPath(relativePath: string): string;
	resolveRendererEntry(kind: RendererEntryKind): IRendererEntry;
	createSandboxWebPreferences(): ISandboxWebPreferences;
}

export const IEnvironmentMainService = createDecorator<IEnvironmentMainService>('environmentMainService');

export interface EnvironmentMainServiceOptions {
	readonly appRoot: string;
	readonly isBuilt: boolean;
	readonly userDataPath: string;
	readonly profileRoot: string;
	readonly rendererRoot: string;
	readonly developmentLauncher: boolean;
	readonly logsHome?: string;
	readonly sessionDataPath?: string;
	readonly urlProtocol?: string;
	readonly rendererUrl?: string;
	readonly isPortable?: boolean;
}

/** Provides resolved desktop paths, packaging flags, and renderer entry metadata to main-process services. */
export class EnvironmentMainService implements IEnvironmentMainService {
	declare readonly _serviceBrand: undefined;

	public readonly appRoot: string;
	public readonly isBuilt: boolean;
	public readonly userDataPath: string;
	public readonly profileRoot: string;
	public readonly rendererRoot: string;
	public readonly userHome: string;
	public readonly globalStorageHome: string;
	public readonly stateResource: URI;
	public readonly argvResource: URI;
	public readonly themesHome: string;
	public readonly logsHome: string;
	public readonly sessionDataPath: string;
	public readonly codeCachePath: string;
	public readonly remoteRuntimeDownloadsPath: string;
	public readonly mainOutputPath: string;
	public readonly utilityOutputPath: string;
	public readonly shellCommandInstallerDirectory: string;
	public readonly developmentLauncher: boolean;
	public readonly urlProtocol: string;
	public readonly isPortable: boolean;
	private readonly rendererUrl: string | undefined;

	constructor(options: EnvironmentMainServiceOptions) {
		this.appRoot = options.appRoot;
		this.isBuilt = options.isBuilt;
		this.userDataPath = options.userDataPath;
		this.profileRoot = options.profileRoot;
		this.rendererRoot = options.rendererRoot;
		this.userHome = join(options.userDataPath, 'User');
		this.globalStorageHome = join(this.userHome, 'globalStorage');
		this.stateResource = URI.file(join(this.globalStorageHome, 'storage.json'));
		this.argvResource = URI.file(join(options.profileRoot, 'argv.json'));
		this.themesHome = join(options.profileRoot, 'themes');
		this.logsHome = options.logsHome ?? join(options.userDataPath, 'logs');
		this.sessionDataPath = options.sessionDataPath ?? join(options.userDataPath, 'session-data');
		this.codeCachePath = join(options.userDataPath, 'compile-cache');
		this.remoteRuntimeDownloadsPath = join(options.userDataPath, 'remote-runtime-downloads');
		// Packaged Main can be bundled independently of native helpers and utility entries.
		this.mainOutputPath = options.isBuilt
			? join(options.appRoot, 'dist', 'main')
			: developmentArtifactsPath(options.appRoot, 'main');
		this.utilityOutputPath = join(this.mainOutputPath, 'src', 'ash', 'code', 'electron-utility');
		this.shellCommandInstallerDirectory = options.isBuilt
			? join(options.appRoot, 'resources', 'cli')
			: join(options.appRoot, 'build', 'code');
		this.developmentLauncher = options.developmentLauncher;
		this.urlProtocol = options.urlProtocol ?? 'ash';
		this.isPortable = options.isPortable ?? Boolean(process.env['ASH_PORTABLE']);
		this.rendererUrl = options.rendererUrl;
	}

	public shellLaunchArguments(): string[] {
		const args = this.isBuilt ? [] : [this.appRoot];
		args.push(`--user-data-dir=${this.userDataPath}`);
		return args;
	}

	public parseMainProcessArguments(argv: readonly string[]): string[] {
		return parseMainProcessArgv({
			arguments: argv,
			packaging: this.isBuilt ? 'packaged' : 'development',
			appPath: this.appRoot,
		});
	}

	public resolvePreloadPath(relativePath: string): string {
		return this.isBuilt
			? join(this.appRoot, 'dist', 'preload', relativePath)
			: developmentArtifactsPath(this.appRoot, 'preload', relativePath);
	}

	public resolveRendererEntry(kind: RendererEntryKind): IRendererEntry {
		const entry = kind === 'screenshot'
			? 'screenshot'
			: kind === 'workbench'
				? 'workbench'
				: kind === 'sessions'
					? 'sessions'
					: 'remoteRuntimeInstall';
		const directory = kind === 'remoteRuntimeInstall' ? 'remote-runtime-install' : kind;
		const relativePath = kind === 'sessions'
			? `sessions/electron-browser/${entry}.html`
			: `electron-browser/${directory}/${entry}.html`;
		const file = join(this.rendererRoot, relativePath);
		const rendererUrl = this.rendererUrl ?? process.env.ASH_RENDERER_URL;
		const useDevelopmentUrl = !this.isBuilt && rendererUrl !== undefined;
		const url = useDevelopmentUrl
			? new URL(`/${relativePath}`, rendererUrl).href
			: pathToFileURL(file).href;
		return { file, url, useDevelopmentUrl };
	}

	public createSandboxWebPreferences(): ISandboxWebPreferences {
		const additionalArguments = [`--ash-os-release=${release()}`];
		if (this.isBuilt) additionalArguments.push('--ash-is-built');
		return {
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			v8CacheOptions: 'bypassHeatCheck',
			preload: this.resolvePreloadPath('src/ash/base/parts/sandbox/electron-browser/preload.cjs'),
			additionalArguments,
		};
	}
}
