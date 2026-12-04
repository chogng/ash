import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { throwIfCancelled } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import { normalizeRemoteWorkspacePath } from '../common/remote.js';

const SSH_HOST_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,251}[A-Za-z0-9])?$/;
const MAX_OUTPUT_LENGTH = 1024 * 1024;

export interface RemoteCommandResult {
	readonly exitCode: number | null;
	readonly stdout: string;
	readonly stderr: string;
}

export interface RemoteCommandObserver {
	readonly onStderrData: (chunk: string) => void;
	readonly input?: string;
	readonly maximumOutputLength?: number;
	readonly signal?: AbortSignal;
}

export type RunRemoteCommand = (executable: string, args: readonly string[], environment: NodeJS.ProcessEnv, observer?: RemoteCommandObserver) => Promise<RemoteCommandResult>;

export function normalizeCredentialFreeSshHost(host: string): string {
	const normalized = host.trim().toLowerCase();
	if (!SSH_HOST_PATTERN.test(normalized)) throw new Error('Remote command requires a credential-free OpenSSH config host');
	return normalized;
}

export function validLocalCommand(value: string): boolean {
	return value.trim().length > 0 && !value.includes('\0') && !value.includes('\n') && !value.includes('\r');
}

export function isCanonicalAbsoluteRemotePath(value: string): boolean {
	try {
		return normalizeRemoteWorkspacePath(value) === value && !value.endsWith('/') && !(value.startsWith('//') && value.slice(2).split('/').length < 3);
	} catch {
		return false;
	}
}

export function runRemoteCommand(executable: string, args: readonly string[], environment: NodeJS.ProcessEnv, observer?: RemoteCommandObserver): Promise<RemoteCommandResult> {
	if (observer?.signal) throwIfCancelled(observer.signal, 'Remote command cancelled');
	// The helper can own SSH children while the Remote host downloads a package.
	// Give cancellation authority over that operation's process tree, not just the helper.
	const child = spawn(executable, [...args], { env: { ...environment }, shell: false, stdio: 'pipe', detached: process.platform !== 'win32' });
	child.stdin.on('error', () => { /* Process exit supplies the command failure. */ });
	child.stdin.end(observer?.input);
	const terminate = (): void => {
		if (child.exitCode !== null || child.signalCode !== null) return;
		if (child.pid === undefined) {
			child.kill();
			return;
		}
		if (process.platform === 'win32') {
			const killer = spawn(
				join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
				['/PID', String(child.pid), '/T', '/F'],
				{ stdio: 'ignore', windowsHide: true },
			);
			killer.once('error', () => child.kill());
			killer.once('exit', code => { if (code !== 0) child.kill(); });
		} else {
			try {
				process.kill(-child.pid, 'SIGTERM');
			} catch {
				child.kill();
			}
		}
	};
	return new Promise((resolve, reject) => {
		let stdout = '';
		let stderr = '';
		let observerFailed = false;
		let observerFailure: unknown;
		let cancelled = false;
		const signal = observer?.signal;
		const removeAbortListener = (): void => signal?.removeEventListener('abort', abort);
		const abort = (): void => {
			cancelled = true;
			terminate();
		};
		signal?.addEventListener('abort', abort, { once: true });
		if (signal?.aborted) abort();
		child.stdout.setEncoding('utf8');
		child.stderr.setEncoding('utf8');
		child.stdout.on('data', chunk => { stdout = appendBounded(stdout, String(chunk), observer?.maximumOutputLength); });
		child.stderr.on('data', chunk => {
			const text = String(chunk);
			if (!observerFailed) {
				try {
					observer?.onStderrData(text);
				} catch (error) {
					observerFailed = true;
					observerFailure = error;
					terminate();
				}
			}
			stderr = appendBounded(stderr, text);
		});
		child.once('error', error => {
			removeAbortListener();
			reject(cancelled ? new CancellationError('Remote command cancelled', signal?.reason) : error);
		});
		child.once('close', exitCode => {
			removeAbortListener();
			if (cancelled) reject(new CancellationError('Remote command cancelled', signal?.reason));
			else if (observerFailed) reject(observerFailure);
			else resolve({ exitCode, stdout, stderr });
		});
	});
}

function appendBounded(value: string, addition: string, maximumLength = MAX_OUTPUT_LENGTH): string {
	const next = value + addition;
	return next.length <= maximumLength ? next : next.slice(0, maximumLength);
}
