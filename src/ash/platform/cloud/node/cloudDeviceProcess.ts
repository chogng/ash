import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { localize } from '../../../nls.js';
import { isAllowedAppServerEnvironmentKey } from '../../agentHost/common/appServerEnvironment.js';

export interface DeviceCredential {
	readonly addr: string;
	readonly ca: string;
	readonly token: string;
	readonly id: string;
}

// Arguments are fixed. No token, pairing code, project path or command appears
// in process listings. Never resolve the executable through a workspace PATH.
export class CloudDeviceProcess {
	constructor(private readonly executable: () => string) { }

	private spawn() {
		const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
			isAllowedAppServerEnvironmentKey(name) && !/^ASH_|^NODE_OPTIONS$|^NODE_PATH$/i.test(name)));
		const child = spawn(this.executable(), ['device', 'desktop'], { cwd: homedir(), env, windowsHide: true, stdio: 'pipe' });
		child.stdin.on('error', () => { /* close reports failures */ });
		return child;
	}

	call<T>(connection: DeviceCredential | undefined, action: { op: string; [key: string]: unknown }): Promise<T> {
		return new Promise((resolve, reject) => {
			const child = this.spawn();
			const timer = setTimeout(() => child.kill(), action.op === 'run' ? 3600000 : 90000);
			let output = '', error = '';
			child.once('error', () => reject(new Error(localize('cloudDevice.unavailable', 'The Ash Cloud device component is unavailable.'))));
			child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
				output += chunk;
				if (output.length > 2 * 1024 * 1024) child.kill();
			});
			child.stderr.setEncoding('utf8').on('data', (chunk: string) => { error = (error + chunk).slice(-2048); });
			child.once('close', code => {
				clearTimeout(timer);
				if (code === 0) {
					try { resolve(JSON.parse(output)); return; } catch { /* reject without echoing credentials */ }
				}
				const reason = error.match(/^Error: (.+)$/mu)?.[1];
				reject(new Error(reason || localize('cloudDevice.failed', 'Could not reach the device. Check the connection and permissions.')));
			});
			child.stdin.end(JSON.stringify({ connection, action }) + '\n');
		});
	}

	serve(connection: DeviceCredential, controller: string, update: (ready: boolean) => void, ended: () => void): () => void {
		const child = this.spawn();
		// The helper owns the process tree only while this parent pipe remains open.
		child.on('error', () => { /* close also fires when spawn fails */ });
		child.stderr.resume();
		const lines = createInterface({ input: child.stdout });
		lines.on('line', line => update(line === '{"ready":true}'));
		child.once('close', ended);
		child.stdin.write(JSON.stringify({ connection, action: { op: 'serve', controller } }) + '\n');
		return () => child.stdin.end();
	}
}
