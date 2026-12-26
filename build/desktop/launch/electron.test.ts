import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { appendFile, copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import { parseConfigFileTextToJson } from 'typescript';
import { isProcessRunning, ProcessRun, registerRunResource } from '../../processes.ts';
import { pythonCommand } from '../../python.ts';
import { resolveElectronConfiguration } from '../../../test/automation/electron.ts';
import { developmentAshPackagePath } from '../runtimeStore.ts';

async function bindAndReleasePort(port = 0): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolveReady, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolveReady));
	const bound = (server.address() as import('node:net').AddressInfo).port;
	await new Promise<void>((resolveClosed, reject) => server.close(error => error ? reject(error) : resolveClosed()));
	return bound;
}

test('Windows releases the Electron debug port while its managed App Server stays alive', {
	skip: process.env.ASH_ELECTRON_LAUNCH_PRODUCT_TESTS !== '1' || process.platform !== 'win32', timeout: 90_000,
}, async t => {
	const repository = resolve(import.meta.dirname, '../../..');
	const port = await bindAndReleasePort();
	const directory = await realpath(await mkdtemp(join(tmpdir(), 'ash-debug-port-')));
	const configuration = resolveElectronConfiguration({
		appServerMode: 'required', userDataDirectory: directory,
		extraArgs: [`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1'],
	});
	// A concurrent development build can retire the generation Electron started
	// with. Query and stop this profile through the current package's controller.
	const daemon = (command: 'version' | 'stop') => promisify(execFile)(
		join(developmentAshPackagePath(repository), 'bin/ash-app-server-daemon.exe'), [command],
		{ env: configuration.env, timeout: 20_000, windowsHide: true },
	);
	const child = spawn(configuration.executablePath, configuration.args, {
		cwd: repository, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true,
		env: { ...configuration.env, ASH_DEV_LAUNCHER: '1', ASH_DEV_AGENTS_WINDOW: '1', ASH_DEV_APP_SERVER_RELOAD: '1' },
	});
	let output = '';
	child.stderr!.on('data', chunk => { output = (output + chunk).slice(-8192); });
	const exited = new Promise<number | null>((resolveExit, reject) => {
		child.once('exit', resolveExit);
		child.once('error', reject);
	});
	const run = new ProcessRun(repository, undefined, 5_000);
	t.after(async () => {
		await run.close();
		await daemon('stop');
		await rm(directory, { recursive: true, force: true, maxRetries: 5 });
	});
	const ready = Promise.race([
		new Promise<void>(resolveReady => child.on('message', message => { if (message === 'ash:dev:ready') resolveReady(); })),
		exited.then(() => assert.fail(output)),
	]);
	await Promise.all([run.own(child, 'desktop'), ready]);
	const { pid } = JSON.parse((await daemon('version')).stdout);
	assert.ok(Number.isSafeInteger(pid) && pid > 0, output);
	assert.match(output, new RegExp(`DevTools listening on ws://127[.]0[.]0[.]1:${port}/`));
	await run.stop('SIGTERM');
	assert.equal(await exited, 0, output);
	// The original port must be reusable before stopping the shared backend.
	await bindAndReleasePort(port);
	assert.equal(JSON.parse((await daemon('version')).stdout).pid, pid);
	assert.ok(isProcessRunning(pid));
});

test('real Ash development services exit after worker death or launcher loss with a stopped worker', {
	skip: process.env.ASH_ELECTRON_LAUNCH_PRODUCT_TESTS !== '1' || process.platform === 'win32', timeout: 180_000,
}, async t => {
	const repository = resolve(import.meta.dirname, '../../..');
	const directory = await realpath(await mkdtemp(join(tmpdir(), 'ash-launch-product-')));
	const runs: ProcessRun[] = [];
	t.after(async () => {
		await Promise.all(runs.map(run => run.stop('SIGTERM')));
		await rm(directory, { recursive: true, force: true });
	});
	const rendererPort = await bindAndReleasePort();
	const cdpPort = await bindAndReleasePort();
	for (const stopWorker of [false, true]) {
		const configuration = resolveElectronConfiguration({ appServerMode: 'disabled', userDataDirectory: join(directory, String(stopWorker)) });
		const child = spawn(process.execPath, [resolve(repository, 'build/desktop/launch/electron.ts'), '--watch', '--dev-services',
		...configuration.args.filter(argument => argument !== repository), `--remote-debugging-port=${cdpPort}`, '--remote-debugging-address=127.0.0.1'], {
			cwd: repository, stdio: 'pipe', env: { ...configuration.env, ASH_RENDERER_URL: `http://127.0.0.1:${rendererPort}`, ASH_DEV_APP_SERVER_RELOAD: '1' },
		});
		let output = '';
		child.stdout.on('data', chunk => { output = (output + chunk).slice(-16_384); });
		child.stderr.on('data', chunk => { output = (output + chunk).slice(-16_384); });
		const run = new ProcessRun(repository, undefined, 5_000);
		runs.push(run);
		await run.own(child);
		const startupDeadline = Date.now() + 60_000;
		let targets: { url: string; }[] = [];
		while (Date.now() < startupDeadline) {
			try { targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(1_000) })).json() as typeof targets; }
			catch { /* Electron's CDP endpoint is not listening yet. */ }
			if (targets.some(target => target.url.startsWith(`http://127.0.0.1:${rendererPort}/`))) break;
			assert.equal(child.exitCode, null, output);
			await delay(100);
		}
		assert.ok(targets.some(target => target.url.startsWith(`http://127.0.0.1:${rendererPort}/`)), output);
		const snapshot = (await promisify(execFile)('ps', ['-axo', 'pid=,ppid=,pgid=,command='])).stdout.trim().split('\n').map(line => {
			const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/u)!;
			return { pid: Number(match[1]), parent: Number(match[2]), group: Number(match[3]), command: match[4] };
		});
		const supervisor = snapshot.find(process => process.parent === child.pid && process.command.includes('/launch/supervisor.ts'))!;
		const worker = snapshot.find(process => process.parent === supervisor?.pid && process.command.includes('/launch/electron.ts'))!;
		assert.ok(worker, output);
		const owned = snapshot.filter(process => process.group === worker.pid);
		assert.ok(owned.some(process => process.command.includes('vite/bin/vite.js')), output);
		assert.ok(owned.some(process => process.command.includes('watch-app-server.ts')), output);
		assert.ok(owned.some(process => process.command.includes('Contents/MacOS/Electron') || /\/electron\s/u.test(process.command)), output);
		await run.own(child);
		if (stopWorker) {
			process.kill(worker.pid, 'SIGSTOP');
			child.kill('SIGKILL');
		} else {
			process.kill(worker.pid, 'SIGKILL');
		}
		const pids = [child.pid!, supervisor.pid, ...owned.map(process => process.pid)];
		const cleanupDeadline = Date.now() + 15_000;
		while (pids.some(isProcessRunning) && Date.now() < cleanupDeadline) await delay(50);
		for (const pid of pids) assert.equal(isProcessRunning(pid), false, `Leaked actual Ash process ${pid}: ${output}`);
		for (const port of [rendererPort, cdpPort]) await bindAndReleasePort(port);
	}
});

test('Desktop F5 configurations use the same persistent profile as pnpm dev', async () => {
	const path = resolve(import.meta.dirname, '../../../.vscode/launch.json');
	const { config, error } = parseConfigFileTextToJson(path, await readFile(path, 'utf8'));
	assert.equal(error, undefined);
	for (const name of ['Ash', 'Ash Agents', 'Ash (Hot Reload)', 'Ash (Native Debug)']) {
		const launch = config.configurations.find((entry: { name: string; }) => entry.name === name);
		assert.equal(launch?.program, '${workspaceFolder}/build/desktop/launch/electron.ts', name);
		assert.ok(launch.args.includes('--watch'), name);
		assert.equal(launch.env?.ASH_DEV_TEMPORARY_PROFILE, undefined, name);
		assert.equal(launch.env?.ASH_HOME, undefined, name);
		assert.ok(!launch.args.some((arg: string) => arg === '--user-data-dir' || arg.startsWith('--user-data-dir=')), name);
	}
});

test('F5 reports busy debug ports and leaves the parent run alive', { timeout: 60_000 }, async t => {
	const repository = resolve(import.meta.dirname, '../../..');
	const directory = await mkdtemp(join(tmpdir(), 'ash-parent-run-'));
	const parent = new ProcessRun(repository, directory, 100);
	t.after(async () => { await parent.close(); await rm(directory, { recursive: true, force: true }); });
	const peer = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
	await parent.own(peer);
	const resource = await registerRunResource(undefined, directory);
	await resource.process(peer);
	const occupied = createServer();
	t.after(() => new Promise<void>(resolveClosed => occupied.close(() => resolveClosed())));
	await new Promise<void>((resolveReady, reject) => occupied.once('error', reject).listen(0, '127.0.0.1', resolveReady));
	const port = (occupied.address() as import('node:net').AddressInfo).port;
	for (const argument of [`--inspect-brk=127.0.0.1:${port}`, `--remote-debugging-port=${port}`]) {
		await assert.rejects(promisify(execFile)(process.execPath, ['build/desktop/launch/electron.ts', '--watch', '--dev-services', argument], {
			cwd: repository, timeout: 25_000, env: { ...process.env, ASH_RENDERER_URL: undefined, ASH_DESKTOP_UI_ONLY: undefined, ASH_SMOKE_RUN_DIRECTORY: directory },
		}), {
			code: 1,
			stderr: new RegExp(`Ash desktop debug port 127[.]0[.]0[.]1:${port} is already in use`, 'u'),
			stdout: '',
		});
		assert.equal(isProcessRunning(peer.pid!), true);
	}
	assert.equal(occupied.listening, true);
});

test('F5 proceeds when the previous session releases its debug port', { timeout: 30_000 }, async t => {
	const repository = resolve(import.meta.dirname, '../../..');
	const server = createServer();
	const close = () => new Promise<void>((resolveClosed, reject) => server.close(error => error ? reject(error) : resolveClosed()));
	t.after(async () => { if (server.listening) await close(); });
	await new Promise<void>((resolveReady, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolveReady));
	const port = (server.address() as import('node:net').AddressInfo).port;
	const launch = promisify(execFile)(process.execPath, ['build/desktop/launch/electron.ts', '--watch', '--dev-services', '--backend-prepared', `--remote-debugging-port=${port}`], {
		cwd: repository, timeout: 20_000, env: { ...process.env, ASH_RENDERER_URL: 'http://localhost:5183' },
	});
	const waiting = Promise.withResolvers<void>();
	let stderr = '';
	launch.child.stderr!.on('data', chunk => {
		stderr += chunk;
		if (stderr.includes(`Waiting for Ash desktop debug port 127.0.0.1:${port}`)) waiting.resolve();
	});
	const failure = assert.rejects(launch, { code: 1, stderr: /--dev-services requires a loopback ASH_RENDERER_URL/u });
	await Promise.race([waiting.promise, failure.then(() => assert.fail('F5 continued while its debug port was still occupied'))]);
	assert.equal(server.listening, true);
	await close();
	await failure;
});

const launchSources = ['build/source-layout.json', 'build/desktop/sourceLayout.ts', 'build/processes.ts', 'build/processGroup.ts', 'build/desktop/launch/electron.ts', 'build/desktop/launch/supervisor.ts', 'build/desktop/electron.ts', 'src/ash/code/common/application.ts', 'src/ash/platform/environment/node/userDataPath.ts', 'build/desktop/host.ts', 'build/desktop/paths.ts', 'build/desktop/runtimeStore.ts', 'build/desktop/appServer.ts', 'build/desktop/liveBuild.ts', 'build/python.ts', 'build/protocol/generate.ts', 'build/lib/incrementalOutput.ts', 'build/lib/watchNativeFile.ts'];

interface ObservedProcess { readonly pid: number; readonly recordedAt: number; }

async function assertProcessesExited(observed: readonly ObservedProcess[], output = ''): Promise<void> {
	if (process.platform !== 'win32') {
		for (const { pid } of observed) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
		return;
	}
	// Windows may reuse short-lived compiler/service PIDs within one test. Only
	// a process born before its fixture log can be the original instance.
	const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `@(Get-Process -Id ${observed.map(process => process.pid).join(',')} -ErrorAction SilentlyContinue | ForEach-Object { @{ pid = $_.Id; started = ([DateTimeOffset]$_.StartTime).ToUnixTimeMilliseconds() } }) | ConvertTo-Json -Compress`], { windowsHide: true, timeout: 15_000 });
	const processes = JSON.parse(stdout || '[]') as { pid: number; started: number; } | { pid: number; started: number; }[];
	const started = new Map((Array.isArray(processes) ? processes : [processes]).map(process => [process.pid, process.started]));
	for (const process of observed) {
		assert.ok(!isProcessRunning(process.pid) || (started.get(process.pid) ?? -Infinity) > process.recordedAt, `Leaked fixture process ${JSON.stringify(process)}; current generation started at ${started.get(process.pid)}: ${output}`);
	}
}

for (const profile of ['default', 'custom', 'separated', 'cancelled', 'temporary'] as const) {
	// Each Windows compiler/restart cycle snapshots its process tree through CIM.
	test(`Electron starts once after valid compilation and restarts only after valid rebuilds (${profile} profile)`, { timeout: process.platform === 'win32' ? 240_000 : 20_000 }, async t => {
		const root = await realpath(await mkdtemp(join(tmpdir(), 'ash-electron-')));
		const desktop = join(root, '.');
		let phaseRevision = 0;
		async function setPhase(phase: string): Promise<void> {
			const temporary = join(desktop, `phase-${phaseRevision++}.tmp`);
			await writeFile(temporary, phase);
			// Publish complete phases so the compiler cannot read a truncated file as a valid build.
			await rename(temporary, join(desktop, 'phase'));
			await appendFile(join(desktop, 'fixture.cjs'), `\n// save ${phaseRevision}\n`);
		}
		async function command(value: string): Promise<void> {
			await writeFile(join(desktop, 'command.tmp'), value);
			await rename(join(desktop, 'command.tmp'), join(desktop, 'command'));
		}
		for (const directory of [
			'build/desktop/launch', 'crates/host-logs', 'crates/host-integrity', 'crates/image-opener',
			'node_modules/@ash/typescript-compiler/bin', 'node_modules/electron', '.build/protocol/typescript', '.build/desktop/localization',
		]) {
			await mkdir(join(root, directory), { recursive: true });
		}
		for (const name of launchSources) {
			await mkdir(join(root, name, '..'), { recursive: true });
			await copyFile(resolve(import.meta.dirname, '../../..', name), join(root, name));
		}
		await writeFile(join(root, 'package.json'), '{"type":"module"}');
		await writeFile(join(root, 'build/desktop/host_logs.py'), '# Native host tools are outside this launcher fixture.\n');
		await symlink(resolve(import.meta.dirname, '../../../node_modules/typescript'), join(root, 'node_modules/typescript'), process.platform === 'win32' ? 'junction' : 'dir');
		for (const project of ['main', 'preload']) {
			await writeFile(join(root, `tsconfig.${project}.json`), JSON.stringify({ compilerOptions: { incremental: true, outDir: `.build/desktop/${project}`, tsBuildInfoFile: `.build/desktop/${project}.tsbuildinfo` }, files: ['fixture.cjs'] }));
		}
		await writeFile(join(desktop, 'package.json'), '{"main":"fixture.cjs","type":"module"}');
		await writeFile(join(desktop, 'node_modules/electron/index.js'), 'module.exports = process.execPath;');
		await writeFile(join(desktop, 'fixture.cjs'), `
      require('node:fs').appendFileSync('launches.log', JSON.stringify({
        pid: process.pid, recordedAt: Date.now(), cwd: process.cwd(), args: process.argv.slice(2),
        temporaryDirectory: require("node:os").tmpdir(), runAsNode: process.env.ELECTRON_RUN_AS_NODE, nodeOptions: process.env.NODE_OPTIONS,
        vscodeInspectorOptions: process.env.VSCODE_INSPECTOR_OPTIONS,
        launchWorker: process.env.ASH_ELECTRON_LAUNCH_WORKER, runDirectory: process.env.ASH_SMOKE_RUN_DIRECTORY, home: process.env.ASH_HOME,
      }) + '\\n');
      if (require('node:fs').existsSync('refuse-startup')) process.exit(0);
      if (require('node:fs').existsSync('busy-startup')) {
        process.send('ash:dev:busy', () => process.exit(0));
        return;
      }
      process.send('ash:dev:ready');
      process.once('disconnect', () => {
        require('node:fs').appendFileSync('stops.log', process.pid + '\\n');
        setTimeout(() => process.exit(0), 750);
      });
      setInterval(() => {
        const fs = require('node:fs');
        if (!fs.existsSync('command')) return;
        const command = fs.readFileSync('command', 'utf8');
        fs.unlinkSync('command');
        if (command === 'relaunch') process.send('ash:dev:relaunch', () => process.exit(0));
        else process.exit(0);
      }, 50);
    `);
		await writeFile(join(desktop, 'node_modules/@ash/typescript-compiler/bin/tsc'), `
      const fs = require('node:fs');
      const path = require('node:path');
      if (fs.existsSync('compiler-active')) throw new Error('Concurrent Host compilers');
      fs.writeFileSync('compiler-active', String(process.pid));
      fs.appendFileSync('compilers.log', JSON.stringify({ pid: process.pid, recordedAt: Date.now(), cwd: process.cwd(), args: process.argv.slice(2) }) + '\\n');
        const phase = fs.readFileSync('phase', 'utf8');
        fs.appendFileSync('started.log', phase + '\\n');
      setTimeout(() => {
        const output = '.build/desktop/preload/src/ash/base/parts/sandbox/electron-browser/preload.cjs';
        fs.mkdirSync(path.dirname(output), { recursive: true });
        fs.writeFileSync(output, phase === 'initial' || phase === 'invalid' ? "require('fs')" : "require('electron')");
        const browserOutput = '.build/desktop/preload/src/ash/platform/browserView/electron-browser/preload-browserView.js';
        fs.mkdirSync(path.dirname(browserOutput), { recursive: true });
        fs.writeFileSync(browserOutput, "require('electron'); // " + (phase === 'preload' ? 'updated' : 'initial'));
        const mainOutput = '.build/desktop/main/src/main.js';
        fs.mkdirSync(path.dirname(mainOutput), { recursive: true });
        fs.writeFileSync(mainOutput, 'export const version = ' + (phase.startsWith('recovered') || phase === 'preload' ? 2 : 1));
        fs.writeFileSync(mainOutput + '.map', JSON.stringify({ sourcesContent: [phase] }));
        fs.appendFileSync('phases.log', phase + '\\n');
        fs.unlinkSync('compiler-active');
        process.exitCode = phase === 'error' ? 1 : 0;
      }, phase === 'slow' ? 600 : 0);
    `);
		await setPhase('initial');
		const custom = profile === 'custom' || profile === 'separated';
		const temporary = profile === 'temporary' || profile === 'cancelled';
		const appData = process.platform === 'darwin' ? join(root, 'Library', 'Application Support') : join(root, 'app-data');
		const home = custom ? join(root, 'custom-profile') : join(appData, 'ash-dev', 'profile');
		const userData = custom ? join(root, 'custom-user-data') : join(appData, 'ash-dev', 'user-data');
		const userDataArgs = profile === 'separated' ? ['--user-data-dir', userData] : [`--user-data-dir=${userData}`];
		const child = spawn(process.execPath, [join(root, 'build/desktop/launch/electron.ts'), '--watch', '--fixture', ...(custom ? userDataArgs : [])], {
			cwd: tmpdir(), windowsHide: true, stdio: 'pipe',
			env: {
				...process.env,
				ELECTRON_RUN_AS_NODE: '1',
				NODE_OPTIONS: '--inspect-publish-uid=http',
				VSCODE_INSPECTOR_OPTIONS: ':::{}',
				ASH_DESKTOP_UI_ONLY: '1',
				HOME: root,
				APPDATA: appData,
				XDG_CONFIG_HOME: appData,
				ASH_HOME: custom ? home : undefined,
				ASH_DEV_TEMPORARY_PROFILE: temporary ? '1' : undefined,
				PYTHON: pythonCommand([]).command,
			},
		});
		let output = '';
		child.stdout.on('data', chunk => { output += chunk; });
		child.stderr.on('data', chunk => { output += chunk; });
		const closed = new Promise(resolvePromise => child.once('close', resolvePromise));
		const run = new ProcessRun(root, undefined, 5_000);
		t.after(async () => {
			await run.stop('SIGTERM');
			await closed;
			await rm(root, { recursive: true, force: true });
		});
		await run.own(child);
		async function lines(file: string): Promise<string[]> {
			const text = await readFile(join(desktop, file), 'utf8').catch(error => {
				if (error.code !== 'ENOENT') throw error;
				return '';
			});
			return text.trim().split('\n').filter(Boolean);
		}
		async function until(predicate: () => Promise<boolean> | boolean): Promise<void> {
			const deadline = Date.now() + (process.platform === 'win32' ? 30_000 : 6_000);
			while (Date.now() < deadline) {
				if (await predicate()) return;
				assert.equal(child.exitCode, null, output);
				await delay(50);
			}
			assert.fail(output);
		}
		await until(() => output.includes('unsupported runtime imports: fs'));
		assert.deepEqual(await lines('launches.log'), []);
		await setPhase('valid');
		await until(async () => (await lines('launches.log')).length === 1);
		const compilers = (await lines('compilers.log')).map(line => JSON.parse(line));
		assert.equal(compilers.length, 2);
		for (const compiler of compilers) {
			assert.equal(compiler.cwd, desktop);
			assert.ok(!compiler.args.includes('--watch'), 'Only the input watcher owns filesystem subscriptions');
			assert.deepEqual(compiler.args.slice(0, 3), ['--build', 'tsconfig.main.json', 'tsconfig.preload.json']);
		}
		await setPhase('unchanged');
		await until(async () => (await lines('phases.log')).includes('unchanged'));
		await delay(300);
		assert.equal((await lines('launches.log')).length, 1, 'Changing only source maps must not restart Electron');
		await setPhase('slow');
		await until(async () => (await lines('started.log')).includes('slow'));
		await setPhase('valid-after-slow');
		await until(async () => (await lines('phases.log')).includes('valid-after-slow'));
		assert.equal((await lines('launches.log')).length, 1, 'A save during compilation queues a build without starting another compiler or restarting unchanged output');
		for (const phase of ['error', 'invalid']) {
			output = '';
			await setPhase(phase);
			await until(async () => (await lines('phases.log')).includes(phase));
			if (phase === 'invalid') await until(() => output.includes('unsupported runtime imports: fs'));
			await delay(300);
			assert.equal((await lines('launches.log')).length, 1);
		}
		await setPhase('recovered');
		await until(async () => (await lines('stops.log')).length === 1);
		// A no-op build while the old process exits must not cancel the pending replacement.
		await setPhase('recovered-unchanged');
		await until(async () => (await lines('launches.log')).length === 2);
		await setPhase('preload');
		await until(async () => (await lines('launches.log')).length === 3);
		await command('relaunch');
		await until(async () => (await lines('launches.log')).length === 4);
		await setPhase('recovered-after-relaunch');
		await until(async () => (await lines('launches.log')).length === 5);
		await writeFile(join(desktop, 'busy-startup'), '');
		await command('relaunch');
		await until(() => output.includes('Waiting for the previous development instance'));
		await rm(join(desktop, 'busy-startup'));
		await until(async () => (await lines('launches.log')).length >= 7);
		const launches = (await lines('launches.log')).map(line => JSON.parse(line));
		const allCompilers = (await lines('compilers.log')).map(line => JSON.parse(line));
		assert.ok(allCompilers.length >= 7);
		const session = temporary ? dirname(launches[0].home) : undefined;
		for (const { pid, recordedAt, ...launch } of launches) {
			assert.ok(pid > 0);
			assert.deepEqual(launch, session ? {
				cwd: desktop, args: ['--fixture', '--user-data-dir=' + join(session, 'user-data')],
				home: join(session, 'profile'), temporaryDirectory: join(session, 'tmp'),
			} : { cwd: desktop, args: ['--fixture', ...userDataArgs], home, temporaryDirectory: tmpdir() });
		}
		if (profile === 'cancelled') {
			await run.stop('SIGTERM');
		} else if (profile === 'custom') {
			// A secondary Electron can exit successfully after forwarding to the old
			// single instance. That must fail the launch, not leave a live watcher.
			await writeFile(join(desktop, 'refuse-startup'), '');
			await command('relaunch');
		} else {
			await command('quit');
		}
		await until(() => child.exitCode !== null || child.signalCode !== null);
		await closed;
		if (session) await assert.rejects(stat(session), { code: 'ENOENT' });
		if (profile === 'cancelled') {
			if (process.platform === 'win32') assert.equal(child.signalCode, 'SIGTERM');
			else assert.equal(child.exitCode, 143, 'Stopping the launch task closes its input watcher and active processes');
		} else {
			assert.equal(child.exitCode, profile === 'custom' ? 1 : 0, output);
		}
		if (profile === 'custom') assert.match(output, /Electron exited before startup completed/u);
		await assertProcessesExited([...launches, ...allCompilers], output);
	});
}

test('cancelling startup retires the backend preparation and its compiler descendants', { timeout: process.platform === 'win32' ? 90_000 : 25_000 }, async t => {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'ash-electron-prepare-')));
	for (const name of launchSources) {
		await mkdir(join(root, name, '..'), { recursive: true });
		await copyFile(resolve(import.meta.dirname, '../../..', name), join(root, name));
	}
	await mkdir(join(root, 'node_modules/electron'), { recursive: true });
	await symlink(resolve(import.meta.dirname, '../../../node_modules/typescript'), join(root, 'node_modules/typescript'), process.platform === 'win32' ? 'junction' : 'dir');
	await writeFile(join(root, 'package.json'), '{"type":"module"}');
	await writeFile(join(root, 'node_modules/electron/index.js'), 'module.exports = process.execPath;');
	await writeFile(join(root, 'build/desktop/develop.py'), `
import json, os, signal, subprocess, sys, time
from pathlib import Path
signal.signal(signal.SIGTERM, lambda *_: None)
child = subprocess.Popen([sys.executable, '-c', 'import os, signal, time; signal.signal(signal.SIGTERM, lambda *_: None); print(os.getpid(), flush=True); time.sleep(300)'], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, text=True)
compiler = int(child.stdout.readline())
Path('preparation.tmp').write_text(json.dumps({'parent': os.getpid(), 'compiler': compiler}))
os.replace('preparation.tmp', 'preparation.json')
print('compiler progress', file=sys.stderr, flush=True)
time.sleep(300)
`);
	const environment: NodeJS.ProcessEnv = { ...process.env, ASH_ELECTRON_LAUNCH_WORKER: '1', PYTHON: pythonCommand([]).command };
	delete environment.ASH_DESKTOP_UI_ONLY;
	// Windows termination cannot run a signal handler. Keep the real supervisor
	// so it can reclaim preparation after the launcher's IPC channel closes.
	if (process.platform === 'win32') delete environment.ASH_ELECTRON_LAUNCH_WORKER;
	const child = spawn(process.execPath, [join(root, 'build/desktop/launch/electron.ts'), '--watch'], { cwd: root, env: environment, stdio: 'pipe', detached: process.platform !== 'win32' });
	let output = '';
	child.stdout.on('data', chunk => { output += chunk; });
	child.stderr.on('data', chunk => { output += chunk; });
	const run = new ProcessRun(root, undefined, 100);
	t.after(async () => { await run.stop('SIGTERM'); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
	await run.own(child);
	let preparation: { parent: number; compiler: number; } | undefined;
	const deadline = Date.now() + (process.platform === 'win32' ? 45_000 : 15_000);
	while (!preparation && Date.now() < deadline) {
		preparation = await readFile(join(root, 'preparation.json'), 'utf8').then(value => JSON.parse(value), error => { if (error.code !== 'ENOENT') throw error; });
		if (!preparation) await delay(50);
	}
	assert.ok(preparation, output);
	while (!output.includes('compiler progress') && Date.now() < deadline) await delay(50);
	assert.match(output, /Preparing the development backend/);
	assert.match(output, /compiler progress/);
	// Signal only the launcher: its cancellation owner must reclaim preparation
	// before this test's fallback ProcessRun performs cleanup.
	child.kill('SIGTERM');
	while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) await delay(50);
	assert.ok(child.exitCode !== null || child.signalCode !== null, output);
	while ([preparation.parent, preparation.compiler].some(isProcessRunning) && Date.now() < deadline) await delay(50);
	for (const pid of [preparation.parent, preparation.compiler]) assert.equal(isProcessRunning(pid), false, `Leaked preparation process ${pid}: ${output}`);
});

test('a stale busy retry cannot replace the instance started by a concurrent rebuild', { timeout: process.platform === 'win32' ? 60_000 : 15_000 }, async t => {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'ash-electron-retry-')));
	for (const name of launchSources) {
		await mkdir(join(root, name, '..'), { recursive: true });
		await copyFile(resolve(import.meta.dirname, '../../..', name), join(root, name));
	}
	await mkdir(join(root, 'node_modules/electron'), { recursive: true });
	await writeFile(join(root, 'node_modules/electron/index.js'), 'module.exports = process.execPath;');
	await writeFile(join(root, 'package.json'), '{"type":"module","main":"fixture.cjs"}');
	await writeFile(join(root, 'phase'), 'initial');
	await writeFile(join(root, 'build/desktop/host.ts'), `
import { watchFile, unwatchFile, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
export async function watchHost(onReady) {
  const file = resolve(import.meta.dirname, '../../phase');
  const done = Promise.withResolvers();
  const update = () => onReady(true, readFileSync(file, 'utf8'));
  watchFile(file, { interval: 10 }, update);
  update();
  return { close: async () => { unwatchFile(file); done.resolve(); }, done: done.promise };
}
`);
	await writeFile(join(root, 'fixture.cjs'), `
const fs = require('node:fs');
if (!fs.existsSync('launches.log')) {
  fs.writeFileSync('launches.log', process.pid + '\\n');
  process.send('ash:dev:busy', () => process.exit(0));
} else {
  fs.appendFileSync('launches.log', process.pid + '\\n');
  process.once('disconnect', () => process.exit(0));
  process.send('ash:dev:ready', () => fs.writeFileSync('ready', ''));
  setInterval(() => {}, 1000);
}
`);
	const child = spawn(process.execPath, [join(root, 'build/desktop/launch/electron.ts'), '--watch'], { cwd: root, stdio: 'pipe', env: { ...process.env, ASH_DESKTOP_UI_ONLY: '1' } });
	let output = '';
	child.stdout.on('data', chunk => { output += chunk; });
	child.stderr.on('data', chunk => { output += chunk; });
	const run = new ProcessRun(root, undefined, 100);
	t.after(async () => { await run.stop('SIGTERM'); await rm(root, { recursive: true, force: true }); });
	await run.own(child);
	async function until(predicate: () => Promise<boolean> | boolean): Promise<void> {
		const deadline = Date.now() + (process.platform === 'win32' ? 30_000 : 6_000);
		while (Date.now() < deadline) { if (await predicate()) return; await delay(10); }
		assert.fail(output);
	}
	await until(() => output.includes('Waiting for the previous development instance'));
	await writeFile(join(root, 'phase'), 'rebuilt');
	await until(() => readFile(join(root, 'ready')).then(() => true, () => false));
	// Let the original 250 ms retry expire after the rebuild has already started
	// its replacement. A stale retry used to stop that healthy process again.
	await delay(1_000);
	assert.equal(child.exitCode, null, output);
	const pids = (await readFile(join(root, 'launches.log'), 'utf8')).trim().split('\n').map(Number);
	assert.equal(pids.length, 2, output);
	assert.equal(isProcessRunning(pids[1]!), true);
});

for (const mode of ['running', 'electronHung', 'rendererStarting', 'watcherFails', 'portBusy', 'supervisorKilled', 'supervisorKilledDuringRendererStartup', 'workerKilled', 'workerKilledDuringRendererStartup', 'workerHung', 'launcherKilledWorkerHung'] as const) {
	test(`F5 launcher owns Renderer and Rust watcher cleanup (${mode})`, { timeout: 90_000 }, async t => {
		const root = await realpath(await mkdtemp(join(tmpdir(), 'ash-debug-services-')));
		for (const name of launchSources) {
			await mkdir(join(root, name, '..'), { recursive: true });
			await copyFile(resolve(import.meta.dirname, '../../..', name), join(root, name));
		}
		await mkdir(join(root, 'node_modules/electron'), { recursive: true });
		await mkdir(join(root, 'build/node_modules/vite/bin'), { recursive: true });
		await writeFile(join(root, 'node_modules/electron/index.js'), 'module.exports = process.execPath;');
		await writeFile(join(root, 'package.json'), '{"type":"module","main":"fixture.cjs"}');
		await writeFile(join(root, 'mode'), mode);
		await writeFile(join(root, 'build/desktop/host.ts'), `
import { existsSync, writeFileSync } from 'node:fs';
writeFileSync('supervisor.pid', JSON.stringify({ pid: process.ppid, recordedAt: Date.now() }));
export async function watchHost(onReady) {
  const done = Promise.withResolvers();
  const timer = setInterval(() => {
    if (!existsSync('hang-worker')) return;
    writeFileSync('worker-hung', '');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  }, 20);
  onReady(true, 'initial');
  return { close: async () => { clearInterval(timer); done.resolve(); }, done: done.promise };
}
`);
		const record = `require('node:fs').appendFileSync('services.log', JSON.stringify({ pid: process.pid, recordedAt: Date.now() }) + '\\n');`;
		await writeFile(join(root, 'fixture.cjs'), `
require('node:fs').writeFileSync('renderer-url', process.env.ASH_RENDERER_URL);
process.once('disconnect', () => {
  const fs = require('node:fs');
  fs.writeFileSync('quit-' + process.pid, String(Date.now()));
  if (fs.readFileSync('mode', 'utf8') === 'electronHung') return;
  setTimeout(() => {
    fs.writeFileSync('saved-' + process.pid, 'saved');
    process.exit(0);
  }, 150);
});
${record}
process.send('ash:dev:ready'); setInterval(() => {}, 1000);
`);
		await writeFile(join(root, 'build/node_modules/vite/bin/vite.js'), `
${record}
require('node:fs').writeFileSync('worker.pid', JSON.stringify({ pid: process.ppid, recordedAt: Date.now() }));
const net = require('node:net');
let port = Number(process.argv[process.argv.indexOf('--port') + 1]);
const server = net.createServer();
server.on('error', error => {
  if (error.code !== 'EADDRINUSE' || !process.argv.includes('--no-strictPort')) throw error;
  server.listen(++port, '127.0.0.1');
});
server.on('listening', () => {
  if (!['rendererStarting', 'supervisorKilledDuringRendererStartup', 'workerKilledDuringRendererStartup'].includes(require('node:fs').readFileSync('mode', 'utf8'))) console.log('\\x1b[32mLocal:\\x1b[0m \\x1b[36mhttp://\\x1b[1m127.0.0.1\\x1b[22m:' + port + '/');
});
server.listen(port, '127.0.0.1');
`);
		await writeFile(join(root, 'build/node_modules/vite/package.json'), '{"type":"commonjs"}');
		await writeFile(join(root, 'build/desktop/watch-app-server.ts'), `
import { appendFileSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
appendFileSync('services.log', JSON.stringify({ pid: process.pid, recordedAt: Date.now() }) + '\\n');
if (readFileSync('mode', 'utf8') === 'watcherFails') process.exit(2);
spawn(process.execPath, ['-e', ${JSON.stringify(`process.on('SIGTERM', () => {}); ${record} setInterval(() => {}, 1000);`)}], { stdio: 'ignore' });
console.log('[app-server] Watching Rust App Server sources');
setInterval(() => {}, 1000);
`);
		const reservation = createServer();
		await new Promise<void>(resolveReady => reservation.listen(0, '127.0.0.1', resolveReady));
		const port = (reservation.address() as import('node:net').AddressInfo).port;
		const closeReservation = () => new Promise<void>((resolveClosed, reject) => reservation.close(error => error ? reject(error) : resolveClosed()));
		if (mode !== 'portBusy') await closeReservation();
		const runs: ProcessRun[] = [];
		t.after(async () => {
			if (reservation.listening) await closeReservation();
			await Promise.all(runs.map(run => run.stop('SIGTERM')));
			await rm(root, { recursive: true, force: true });
		});
		const services = async (): Promise<ObservedProcess[]> => readFile(join(root, 'services.log'), 'utf8').then(text => text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)), () => []);
		const pids = async (): Promise<number[]> => (await services()).map(process => process.pid);
		const supervisorKilled = mode === 'supervisorKilled' || mode === 'supervisorKilledDuringRendererStartup';
		const rendererStarting = mode === 'rendererStarting' || mode === 'supervisorKilledDuringRendererStartup' || mode === 'workerKilledDuringRendererStartup';
		const workerKilled = mode === 'workerKilled' || mode === 'workerKilledDuringRendererStartup';
		const workerHung = mode === 'workerHung' || mode === 'launcherKilledWorkerHung';
		for (let attempt = 0; attempt < (mode === 'running' || supervisorKilled || workerKilled ? 2 : 1); attempt++) {
			const run = new ProcessRun(root, undefined, 100);
			runs.push(run);
			const previousCount = (await pids()).length;
			const child = spawn(process.execPath, [join(root, 'build/desktop/launch/electron.ts'), '--watch', '--dev-services', '--backend-prepared'], {
				cwd: root, stdio: 'pipe', env: { ...process.env, ASH_DESKTOP_UI_ONLY: undefined, ASH_DEV_APP_SERVER_RELOAD: '1', ASH_RENDERER_URL: `http://127.0.0.1:${port}` },
			});
			let output = '';
			child.stdout.on('data', chunk => { output += chunk; });
			child.stderr.on('data', chunk => { output += chunk; });
			await run.own(child);
			const startupDeadline = Date.now() + (process.platform === 'win32' ? 30_000 : 15_000);
			const expectedCount = rendererStarting ? 1 : mode === 'watcherFails' ? 2 : 4;
			while ((await pids()).length < previousCount + expectedCount && Date.now() < startupDeadline) await delay(20);
			assert.equal((await pids()).length, previousCount + expectedCount, output);
			let rendererPort = port;
			if (expectedCount === 4) {
				const rendererUrl = new URL(await readFile(join(root, 'renderer-url'), 'utf8'));
				assert.equal(rendererUrl.hostname, '127.0.0.1');
				rendererPort = Number(rendererUrl.port);
				if (mode === 'portBusy') {
					assert.ok(rendererPort > port, output);
					assert.ok(reservation.listening);
				} else {
					assert.equal(rendererPort, port, output);
				}
			}
			const worker = JSON.parse(await readFile(join(root, 'worker.pid'), 'utf8')) as ObservedProcess;
			const supervisor = JSON.parse(await readFile(join(root, 'supervisor.pid'), 'utf8')) as ObservedProcess;
			if (workerKilled) {
				await run.own(child);
				process.kill(worker.pid, 'SIGKILL');
			} else if (workerHung) {
				await run.own(child);
				await writeFile(join(root, 'hang-worker'), '');
				while (!await readFile(join(root, 'worker-hung')).then(() => true, () => false) && Date.now() < startupDeadline) await delay(20);
				assert.ok(await readFile(join(root, 'worker-hung')));
				if (mode === 'launcherKilledWorkerHung') child.kill('SIGKILL');
			} else if (supervisorKilled) {
				// Retain the tree for test teardown, but signal only the supervisor:
				// the worker must reclaim its own services after the IPC channel closes.
				await run.own(child);
				child.kill('SIGKILL');
			} else if (mode !== 'watcherFails') {
				// Windows terminates only this process. The launcher's own supervisor
				// must reclaim the tree before the test runner performs its teardown.
				await run.own(child);
				child.kill('SIGTERM');
			}
			// Startup must not consume the supervisor's independent termination budget.
			const cleanupDeadline = Date.now() + (workerHung ? 50_000 : process.platform === 'win32' ? 30_000 : 15_000);
			while (child.exitCode === null && child.signalCode === null && Date.now() < cleanupDeadline) await delay(20);
			if (supervisorKilled || mode === 'launcherKilledWorkerHung') assert.equal(child.signalCode, 'SIGKILL', output);
			else if (workerKilled || workerHung) assert.equal(child.exitCode, 1, output);
			else if (mode !== 'watcherFails' && process.platform === 'win32') assert.equal(child.signalCode, 'SIGTERM', output);
			else assert.equal(child.exitCode, mode === 'watcherFails' ? 1 : 143, output);
			const owned = [supervisor, worker, ...(await services()).slice(previousCount)];
			while (owned.some(process => isProcessRunning(process.pid)) && Date.now() < cleanupDeadline) await delay(20);
			await assertProcessesExited(owned, output);
			if (mode === 'running' || mode === 'supervisorKilled' || mode === 'electronHung') {
				const electron = owned.at(-1)!;
				const requested = Number(await readFile(join(root, `quit-${electron.pid}`), 'utf8'));
				if (mode === 'electronHung') {
					assert.ok(Date.now() - requested >= 4_500, 'Electron lost its shutdown grace period');
				} else {
					assert.equal(await readFile(join(root, `saved-${electron.pid}`), 'utf8'), 'saved');
				}
			}
			if (mode === 'workerHung') assert.match(output, /Development worker stopped responding/u);
			if (mode === 'portBusy') {
				assert.equal(reservation.listening, true, 'An unrelated port owner must survive launcher cleanup');
				await closeReservation();
			}
			await new Promise<void>((resolveReady, reject) => reservation.once('error', reject).listen(rendererPort, '127.0.0.1', resolveReady));
			await closeReservation();
		}
	});
}
