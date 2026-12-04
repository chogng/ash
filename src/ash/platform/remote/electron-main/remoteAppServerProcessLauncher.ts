import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { URI } from '../../../base/common/uri.js';
import { AppServerProtocolIncompatibleError } from '../../agentHost/common/appServerProtocolCompatibility.js';
import type { IAppServerProcessLauncher } from '../../agentHost/electron-main/appServerProcessLauncher.js';
import type { AppServerDaemonLauncher } from '../../app-server-daemon/electron-main/appServerDaemonLauncher.js';
import { createSshRemoteWorkspaceUri, getRemoteAuthority, getRemoteWorkspacePath, isWindowsRemotePath, SSH_REMOTE_INITIALIZE_TIMEOUT_MS, type SshRemoteAuthority } from '../common/remote.js';
import { isCanonicalAbsoluteRemotePath, runRemoteCommand, validLocalCommand } from './remoteCommand.js';

interface SshRuntimeProbeOptions {
	readonly environment: NodeJS.ProcessEnv;
}

export interface SshRuntimeProbeResult {
	readonly exitCode: number | null;
	readonly stdout: string;
	readonly stderr: string;
}

export type ProbeSshRuntime = (executable: string, args: readonly string[], options: SshRuntimeProbeOptions) => Promise<SshRuntimeProbeResult>;

/** Main-owned provisioning callback bound to a trusted package artifact by the product host. */
export type ProvisionSshRuntime = (host: string) => Promise<string>;
export type ResolveSshRuntime = (host: string, workspace: string) => Promise<string | undefined>;
export type ActivateSshRuntime = (host: string, workspace: string, runtime: string) => Promise<void>;
export type RollbackSshRuntime = (host: string, workspace: string, sshExecutable: string) => Promise<string>;
export type SettleSshRuntimeProvision = () => void;

export interface RemoteAppServerProcessLauncherOptions {
	readonly workspace: URI | SshRemoteAuthority;
	readonly configurationPath?: string;
	readonly sshExecutable: string;
	readonly remoteExecutable: string;
	readonly localEnvironment: NodeJS.ProcessEnv;
	readonly carrier: AppServerDaemonLauncher;
	readonly probeRuntime?: ProbeSshRuntime;
	readonly provisionRuntime?: ProvisionSshRuntime;
	readonly settleRuntimeProvision?: SettleSshRuntimeProvision;
	readonly resolveRuntime?: ResolveSshRuntime;
	readonly activateRuntime?: ActivateSshRuntime;
	readonly rollbackRuntime?: RollbackSshRuntime;
}

/** Classifies a failed Desktop-side runtime availability check before App Server startup. */
export class SshRuntimeProbeError extends Error {
	constructor(readonly kind: 'runtime-unavailable' | 'transport', message: string) {
		super(message);
		this.name = 'SshRuntimeProbeError';
	}
}

/** Selects a verified remote runtime for a local shared-backend connection carrier. */
export class RemoteAppServerProcessLauncher implements IAppServerProcessLauncher {
	private readonly host: string;
	private readonly probeRuntime: ProbeSshRuntime;
	private workspacePath: string | undefined;
	// Runtime selection belongs to the connection profile chosen at startup, even after its folder is closed.
	private readonly profileWorkspacePath: string | undefined;
	private remoteExecutable: string;
	private profileResolved = false;
	private provisionAttempted = false;
	private workspaceFileUpgrade: Promise<void> | undefined;

	readonly description: string;
	readonly initializeTimeoutMs = SSH_REMOTE_INITIALIZE_TIMEOUT_MS;

	constructor(readonly options: RemoteAppServerProcessLauncherOptions) {
		const authority = options.workspace instanceof URI ? getRemoteAuthority(options.workspace) : options.workspace;
		if (!authority || authority.type !== 'ssh') throw new Error('SSH App Server launcher requires an SSH Remote workspace');
		if (!validLocalCommand(options.sshExecutable) || !validLocalCommand(options.remoteExecutable)) throw new Error('SSH and Remote Ash executable names must be non-empty and contain no control characters');
		this.host = authority.host;
		this.workspacePath = options.workspace instanceof URI ? getRemoteWorkspacePath(options.workspace) : undefined;
		this.profileWorkspacePath = options.configurationPath ?? this.workspacePath;
		this.description = `ssh://${authority.host}`;
		this.remoteExecutable = options.remoteExecutable;
		this.probeRuntime = options.probeRuntime ?? defaultProbe;
	}

	/** Whether this product host supplied a credential-free, verified profile rollback. */
	get runtimeRollbackAvailable(): boolean {
		return this.options.rollbackRuntime !== undefined && this.profileWorkspacePath !== undefined;
	}

	/** Absolute remote OS Workspace root selected for the next connection. */
	get workspaceRoot(): string | undefined {
		return this.workspacePath;
	}

	/** Retargets this same SSH authority without moving credentials or execution into Renderer. */
	replaceWorkspaceRoot(root: string | undefined): void {
		this.workspacePath = root === undefined ? undefined : getRemoteWorkspacePath(createSshRemoteWorkspaceUri(this.host, root));
		this.profileResolved = false;
	}

	async validate(): Promise<void> {
		await this.options.carrier.validate();
		this.provisionAttempted = false;
		if (!this.profileResolved && this.options.resolveRuntime && this.profileWorkspacePath !== undefined) {
			const stored = await this.options.resolveRuntime(this.host, this.profileWorkspacePath);
			if (stored !== undefined) {
				if (!isCanonicalAbsoluteRemotePath(stored)) throw new Error('Stored Remote runtime is not a canonical absolute remote path');
				this.remoteExecutable = stored;
			}
			this.profileResolved = true;
		}
		const result = await this.probe(this.remoteExecutable);
		const resolved = resolvedRuntime(result);
		if (resolved !== undefined) {
			this.remoteExecutable = resolved;
			return;
		}
		if (!runtimeMissing(result)) throw runtimeProbeTransportError(result);
		if (!this.options.provisionRuntime) {
			throw new SshRuntimeProbeError('runtime-unavailable', `Remote runtime '${this.remoteExecutable}' is not installed or is not on the remote PATH`);
		}
		await this.provision();
	}

	async didInitialize(): Promise<void> {
		if (this.profileWorkspacePath !== undefined) await this.options.activateRuntime?.(this.host, this.profileWorkspacePath, this.remoteExecutable);
	}

	/** Selects the previous runtime only after the host callback verifies its SSH compatibility. */
	async rollbackRuntime(): Promise<void> {
		const rollbackRuntime = this.options.rollbackRuntime;
		if (!rollbackRuntime || this.profileWorkspacePath === undefined) throw new Error('Remote runtime rollback is not available for this connection');
		const runtime = await rollbackRuntime(this.host, this.profileWorkspacePath, this.options.sshExecutable);
		if (!validLocalCommand(runtime) || !isCanonicalAbsoluteRemotePath(runtime)) {
			throw new Error('Remote runtime rollback returned an invalid executable path');
		}
		this.remoteExecutable = runtime;
		this.profileResolved = true;
		this.provisionAttempted = false;
	}

	async recoverInitializationFailure(error: unknown): Promise<boolean> {
		if (!(error instanceof AppServerProtocolIncompatibleError) || !this.options.provisionRuntime || this.provisionAttempted) return false;
		await this.provision();
		return true;
	}

	launch(): ChildProcessWithoutNullStreams {
		const environment: Record<string, string> = { ...this.options.carrier.environment, ASH_REMOTE_HOST: this.host, ASH_REMOTE_RUNTIME: this.remoteExecutable };
		delete environment.ASH_WORKSPACE_ROOT;
		delete environment.ASH_DIR_GRANT_SOURCE;
		if (this.workspacePath === undefined) delete environment.ASH_REMOTE_ROOT;
		else environment.ASH_REMOTE_ROOT = this.workspacePath;
		this.options.carrier.replaceEnvironment(environment);
		return this.options.carrier.launch();
	}

	/** Calls the exact-file operation on the same verified runtime and SSH alias. */
	async workspaceFile(resource: URI, request: object, signal?: AbortSignal): Promise<unknown> {
		if (getRemoteAuthority(resource)?.host !== this.host) throw new TypeError('Remote workspace file belongs to another host');
		const path = getRemoteWorkspacePath(resource);
		const input = JSON.stringify({ path, request });
		const run = () => {
			const executable = this.remoteExecutable;
			const windows = isWindowsRemotePath(path);
			const command = windows
				? `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(`& '${executable.replaceAll("'", "''")}' workspace-file; exit $LASTEXITCODE`, 'utf16le').toString('base64')}`
				: `${quotePosixShellArgument(executable)} workspace-file`;
			return runRemoteCommand(this.options.sshExecutable, sshCommandArguments(this.host, command), this.options.localEnvironment, {
				input, maximumOutputLength: 13 * 1024 * 1024, onStderrData: () => { }, signal,
			});
		};
		let result = await run();
		// The previous connector's usage error proves it rejected the command
		// before any file I/O. Only this failure permits replay after an upgrade.
		if (result.exitCode === 1 && result.stderr.includes('ash-remote-server: usage: ash-remote-server connect |') && this.options.provisionRuntime) {
			if (!this.provisionAttempted) {
				this.workspaceFileUpgrade = this.provision().finally(() => { this.workspaceFileUpgrade = undefined; });
			}
			await this.workspaceFileUpgrade;
			result = await run();
		}
		if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `SSH workspace file operation failed (${result.exitCode})`);
		return JSON.parse(result.stdout);
	}

	private async provision(): Promise<void> {
		const provisionRuntime = this.options.provisionRuntime;
		if (!provisionRuntime) throw new SshRuntimeProbeError('runtime-unavailable', 'No trusted Remote runtime provisioner is available');
		try {
			this.provisionAttempted = true;
			const installedExecutable = await provisionRuntime(this.host);
			if (!validLocalCommand(installedExecutable) || !isCanonicalAbsoluteRemotePath(installedExecutable)) {
				throw new SshRuntimeProbeError('runtime-unavailable', 'Remote runtime installer returned an invalid executable path');
			}
			this.remoteExecutable = installedExecutable;
			const installedResult = await this.probe(this.remoteExecutable);
			const resolved = resolvedRuntime(installedResult);
			if (resolved !== undefined) {
				this.remoteExecutable = resolved;
				return;
			}
			if (runtimeMissing(installedResult)) {
				throw new SshRuntimeProbeError('runtime-unavailable', `Installed Remote runtime '${this.remoteExecutable}' is not executable`);
			}
			throw runtimeProbeTransportError(installedResult);
		} finally {
			this.options.settleRuntimeProvision?.();
		}
	}

	private async probe(executable: string): Promise<SshRuntimeProbeResult> {
		const windows = isWindowsRemotePath(this.workspacePath ?? this.profileWorkspacePath ?? executable);
		const result = await this.probeRuntime(
			this.options.sshExecutable,
			sshRuntimeProbeArguments(this.host, executable, windows),
			{ environment: this.options.localEnvironment },
		);
		if (windows || this.workspacePath !== undefined || resolvedRuntime(result) !== undefined || runtimeMissing(result)) return result;
		// An authority can be opened before its workspace is selected. Windows OpenSSH
		// may use cmd.exe or PowerShell, so a failed POSIX probe needs an OS-safe fallback.
		return this.probeRuntime(this.options.sshExecutable, sshRuntimeProbeArguments(this.host, executable, true), { environment: this.options.localEnvironment });
	}
}

const RUNTIME_FOUND_MARKER = '__ASH_REMOTE_RUNTIME_FOUND__:';
const RUNTIME_MISSING_MARKER = '__ASH_REMOTE_RUNTIME_MISSING__';

/** Builds the non-interactive SSH command used by Main to classify runtime availability. */
export function sshRuntimeProbeArguments(host: string, executable: string, windows = false): readonly string[] {
	return sshCommandArguments(host, remoteRuntimeProbeCommand(executable, windows));
}

function sshCommandArguments(host: string, command: string): readonly string[] {
	return [
		'-T',
		'-o',
		'BatchMode=yes',
		'-o',
		'ConnectTimeout=30',
		'-o',
		'ServerAliveInterval=15',
		'-o',
		'ServerAliveCountMax=3',
		host,
		command,
	];
}

function remoteRuntimeProbeCommand(executable: string, windows: boolean): string {
	if (windows) {
		const literal = `'${executable.replaceAll("'", "''")}'`;
		const script = `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false); $c=Get-Command -Name ([WildcardPattern]::Escape(${literal})) -CommandType Application -ErrorAction SilentlyContinue; if ($c) { [Console]::WriteLine('${RUNTIME_FOUND_MARKER}'+$c[0].Source.Replace('\\','/')); exit 0 }; [Console]::WriteLine('${RUNTIME_MISSING_MARKER}'); exit 127`;
		return `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, 'utf16le').toString('base64')}`;
	}
	const quotedExecutable = quotePosixShellArgument(executable);
	return `if command -v ${quotedExecutable} >/dev/null 2>&1; then printf '%s%s\\n' '${RUNTIME_FOUND_MARKER}' \"$(command -v ${quotedExecutable})\"; else printf '%s\\n' '${RUNTIME_MISSING_MARKER}'; exit 127; fi`;
}

function quotePosixShellArgument(value: string): string {
	if (value.includes('\0') || value.includes('\n') || value.includes('\r')) throw new Error('Remote command arguments must not contain control characters');
	return `'${value.replaceAll("'", `'\\''`)}'`;
}

function resolvedRuntime(result: SshRuntimeProbeResult): string | undefined {
	const resolved = result.stdout.split(/\r?\n/u).map(line => line.trim()).find(line => line.startsWith(RUNTIME_FOUND_MARKER));
	if (resolved === undefined) return undefined;
	const executable = resolved.slice(RUNTIME_FOUND_MARKER.length).trim();
	if (!isCanonicalAbsoluteRemotePath(executable)) throw new SshRuntimeProbeError('transport', 'Remote runtime probe returned a non-canonical executable path');
	return executable;
}

function runtimeMissing(result: SshRuntimeProbeResult): boolean {
	return result.stdout.split(/\r?\n/u).some(line => line.trim() === RUNTIME_MISSING_MARKER);
}

function runtimeProbeTransportError(result: SshRuntimeProbeResult): SshRuntimeProbeError {
	const diagnostic = result.stderr.trim();
	return new SshRuntimeProbeError(
		'transport',
		diagnostic ? `Remote runtime probe failed: ${diagnostic}` : `Remote runtime probe exited with code ${result.exitCode ?? 'unknown'}`,
	);
}

function defaultProbe(executable: string, args: readonly string[], options: SshRuntimeProbeOptions): Promise<SshRuntimeProbeResult> {
	const child = spawn(executable, [...args], { env: { ...options.environment }, shell: false, stdio: 'pipe' });
	return new Promise((resolve, reject) => {
		let stdout = '';
		let stderr = '';
		child.stdout.setEncoding('utf8');
		child.stderr.setEncoding('utf8');
		child.stdout.on('data', chunk => { stdout = appendBounded(stdout, String(chunk)); });
		child.stderr.on('data', chunk => { stderr = appendBounded(stderr, String(chunk)); });
		child.once('error', reject);
		child.once('close', (exitCode) => resolve({ exitCode, stdout, stderr }));
	});
}

function appendBounded(value: string, addition: string): string {
	const next = value + addition;
	return next.length <= 8_192 ? next : next.slice(0, 8_192);
}
