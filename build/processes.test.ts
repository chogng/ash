import assert from 'node:assert/strict';
import childProcess, { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { chmod, copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join, parse, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { isProcessRunning, ProcessRun, withProcessRun } from './processes.ts';

const repository = resolve(import.meta.dirname, '..');

test('a nested process run cleans its own temporary files and leaves the caller’s directory', async () => {
	await withProcessRun(repository, async (parent, environment) => {
		const directory = environment.ASH_SMOKE_RUN_DIRECTORY!;
		const sentinel = join(directory, 'parent.txt');
		await writeFile(sentinel, 'parent owns this');
		const result = await parent.command(process.execPath, ['--input-type=module', '-e', [
			'import { writeFile } from "node:fs/promises";',
			'import { join } from "node:path";',
			'import { withProcessRun } from ' + JSON.stringify(pathToFileURL(join(repository, 'build/processes.ts')).href) + ';',
			'await withProcessRun(process.cwd(), async (_run, environment) => {',
			'  await writeFile(join(environment.TEMP, "child.txt"), "child owns this");',
			'  console.log(environment.ASH_SMOKE_RUN_DIRECTORY);',
			'  throw new Error("deliberate child failure");',
			'}).catch(error => { if (error.message !== "deliberate child failure") throw error; });',
		].join('\n')], environment, true);
		assert.equal(result.code, 0, result.output);
		const child = result.output.trim();
		assert.equal(dirname(child), directory);
		await assert.rejects(stat(child), { code: 'ENOENT' });
		assert.equal(await readFile(sentinel, 'utf8'), 'parent owns this');
	});
});

test('an inherited drive root is rejected before the action runs', async () => {
	const source = 'import { withProcessRun } from ' + JSON.stringify(pathToFileURL(join(repository, 'build/processes.ts')).href) + '; '
		+ 'await withProcessRun(process.cwd(), () => { throw new Error("action ran"); });';
	await assert.rejects(promisify(execFile)(process.execPath, ['--input-type=module', '-e', source], {
		cwd: repository, env: { ...process.env, ASH_SMOKE_RUN_DIRECTORY: parse(repository).root },
	}), { code: 1, stderr: /Inherited process run directory must be under the system temporary directory/u });
});

test('Windows ignores an overridden TEMP at the drive root', { skip: process.platform !== 'win32' }, async () => {
	const source = 'import { withProcessRun } from ' + JSON.stringify(pathToFileURL(join(repository, 'build/processes.ts')).href) + '; '
		+ 'await withProcessRun(process.cwd(), async (_run, environment) => console.log(environment.ASH_SMOKE_RUN_DIRECTORY));';
	const drive = parse(repository).root;
	const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', source], {
		cwd: repository, env: { ...process.env, TEMP: drive, TMP: drive, ASH_SMOKE_RUN_DIRECTORY: undefined },
	});
	const directory = stdout.trim();
	const path = relative(join(process.env.LOCALAPPDATA!, 'Temp'), directory);
	assert.ok(path.startsWith('ash-run-') && !path.includes(sep), directory);
	await assert.rejects(stat(directory), { code: 'ENOENT' });
});

for (const fails of [false, true]) {
	test(`process runs remove worker temporary files after ${fails ? 'failure' : 'success'}`, async () => {
		let temporary = '';
		let directory = '';
		const failure = new Error('deliberate worker failure');
		const action = withProcessRun(repository, async (run, environment) => {
			directory = environment.ASH_SMOKE_RUN_DIRECTORY!;
			const result = await run.command(process.execPath, ['--input-type=module', '-e', `
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const directory = await mkdtemp(join(tmpdir(), 'ash-abandoned-worker-'));
await writeFile(join(directory, 'fixture.txt'), 'test-owned contents');
console.log(directory);
process.exit(${fails ? 17 : 0});
`], environment, true);
			assert.equal(result.code, fails ? 17 : 0);
			temporary = result.output.trim();
			assert.ok(temporary);
			assert.equal(await readFile(join(temporary, 'fixture.txt'), 'utf8'), 'test-owned contents');
			if (fails) throw failure;
		});
		try {
			if (fails) await assert.rejects(action, error => error === failure);
			else await action;
			await assert.rejects(readFile(join(temporary, 'fixture.txt')), { code: 'ENOENT' });
			await assert.rejects(stat(directory), { code: 'ENOENT' });
		} finally {
			// Remove the deliberate orphan too if this regression fails before the fix.
			if (temporary) await rm(temporary, { recursive: true, force: true });
		}
	});
}

test('process runs propagate worker failures after cleanup', async () => {
	const failure = new Error('worker failed after cleanup');
	await assert.rejects(withProcessRun(repository, async run => {
		await run.close();
		throw failure;
	}), error => error === failure);
});

test('a cleanup failure preserves the original worker failure', async () => {
	const failure = new Error('worker failed before cleanup');
	await assert.rejects(withProcessRun(repository, async (_run, environment) => {
		await writeFile(join(environment.ASH_SMOKE_RUN_DIRECTORY!, 'resource-invalid.json'), '{');
		throw failure;
	}), error => error instanceof AggregateError && error.errors.includes(failure) && error.errors.some(item => item instanceof SyntaxError));
});

test('Windows process preflight identifies a denied piped helper launch', { skip: process.platform !== 'win32' }, async t => {
	const denied = Object.assign(new Error('spawn EPERM'), { code: 'EPERM' });
	const spawnMock = t.mock.method(childProcess, 'spawn', () => { throw denied; });
	syncBuiltinESMExports();
	const run = new ProcessRun(repository);
	try {
		await assert.rejects(run.prepare(), {
			message: /process-table helper launch with piped stdio/u,
			cause: denied,
		});
		await run.close();
		assert.equal(spawnMock.mock.callCount(), 1);
	} finally {
		spawnMock.mock.restore();
		syncBuiltinESMExports();
	}
});

test('Windows process discovery ignores an inherited incompatible PowerShell module path', { skip: process.platform !== 'win32', timeout: 90_000 }, async t => {
	const directory = await mkdtemp(join(tmpdir(), 'ash-process-modules-'));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PSMODULEPATH'));
	const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
import { ProcessRun } from ${JSON.stringify(pathToFileURL(join(repository, 'build/processes.ts')).href)};
await new ProcessRun(process.cwd()).close();
console.log('process-snapshot-ok');
`], { cwd: repository, env: { ...environment, PSModulePath: join(directory, 'missing-modules') }, windowsHide: true, timeout: 60_000 });
	assert.match(stdout, /process-snapshot-ok/u);
});

test('Windows cleanup ignores an exited process retained by another process handle', { skip: process.platform !== 'win32', timeout: 60_000 }, async t => {
	const child = spawn(process.execPath, ['-e', 'process.on("message", () => process.exit(0)); setInterval(() => {}, 1000);'], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
	const run = new ProcessRun(repository, undefined, 100);
	let holder: ChildProcessWithoutNullStreams | undefined;
	t.after(async () => {
		if (holder) {
			holder.stdin.end('release\n');
			if (holder.exitCode === null) await once(holder, 'exit');
		}
		if (child.exitCode === null) child.kill();
		await run.close();
	});
	await run.own(child);
	holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$held = [System.Diagnostics.Process]::GetProcessById(${child.pid}); $handle = $held.Handle; [Console]::WriteLine('ready'); [Console]::ReadLine() | Out-Null; $held.Dispose()`], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
	await new Promise<void>((resolveReady, reject) => {
		holder!.stdout.once('data', () => resolveReady());
		holder!.once('error', reject);
		holder!.once('exit', code => { if (code !== 0) reject(new Error(`Handle holder exited with ${code}`)); });
	});
	const exited = once(child, 'exit');
	child.send('exit');
	await exited;
	assert.equal(isProcessRunning(child.pid!), false);
	await run.close();
});

test('Windows process ownership tracks and cleans a live parent and child', { skip: process.platform !== 'win32', timeout: 60_000 }, async t => {
	const child = spawn(process.execPath, ['-e', `
const { spawn } = require('node:child_process');
const helper = spawn(process.execPath, ['-e', 'process.send(process.pid); setInterval(() => {}, 1000)'], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
helper.once('message', pid => process.send(pid));
setInterval(() => {}, 1000);
`], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
	const ready = new Promise<number>(resolveReady => child.once('message', pid => resolveReady(Number(pid))));
	const run = new ProcessRun(repository, undefined, 100);
	let holder: ChildProcessWithoutNullStreams | undefined;
	t.after(async () => {
		try { await run.close(); }
		finally {
			if (holder?.exitCode === null) {
				holder.stdin.end('check\n');
				await once(holder, 'close');
			}
		}
	});
	const helper = await ready;
	await run.own(child);
	// Retain both original process objects: high-concurrency tests can reuse a
	// recently exited helper's PID before a PID-only assertion runs.
	holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$held = @(${child.pid}, ${helper}) | ForEach-Object { [System.Diagnostics.Process]::GetProcessById($_) }; $handles = @($held | ForEach-Object { $_.Handle }); try { [Console]::WriteLine('ready'); [Console]::ReadLine() | Out-Null; @($held | ForEach-Object { $_.Refresh(); $_.HasExited }) | ConvertTo-Json -Compress } finally { $held | ForEach-Object { $_.Dispose() } }`], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
	let output = '';
	holder.stdout.on('data', chunk => { output += chunk; });
	await new Promise<void>((resolveReady, reject) => {
		holder!.stdout.once('data', () => resolveReady());
		holder!.once('error', reject);
		holder!.once('exit', code => { if (code !== 0) reject(new Error(`Handle holder exited with ${code}`)); });
	});
	await run.close();
	const closed = once(holder, 'close');
	holder.stdin.end('check\n');
	const [code] = await closed;
	assert.equal(code, 0, output);
	assert.deepEqual(JSON.parse(output.trim().split(/\r?\n/u).at(-1)!), [true, true], 'Both original process objects have exited');
});

test('Windows cleanup terminates an owned process when taskkill fails', { skip: process.platform !== 'win32', timeout: 90_000 }, async t => {
	const directory = await mkdtemp(join(tmpdir(), 'ash-taskkill-failure-'));
	t.after(() => rm(directory, { recursive: true, force: true }));
	// The worker's current directory shadows taskkill with a command that rejects its arguments.
	await copyFile(join(process.env.SystemRoot!, 'System32', 'where.exe'), join(directory, 'taskkill.exe'));
	const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { isProcessRunning, ProcessRun } from ${JSON.stringify(pathToFileURL(join(repository, 'build/processes.ts')).href)};
const child = spawn(process.execPath, ['-e', 'process.send(process.pid); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
const run = new ProcessRun(process.cwd());
try {
	await once(child, 'message');
	await run.own(child);
	assert.throws(() => execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }));
	assert.equal(isProcessRunning(child.pid), true);
	await run.close();
	assert.equal(isProcessRunning(child.pid), false);
	console.log('native cleanup completed');
} finally {
	if (child.exitCode === null && child.signalCode === null) child.kill();
}
`], { cwd: directory, windowsHide: true, timeout: 75_000 });
	assert.match(stdout, /native cleanup completed/u);
});

for (const ignoresSignal of [false, true]) {
	test(`owned process trees exit when the root ${ignoresSignal ? 'ignores' : 'handles'} termination`, { skip: process.platform === 'win32', timeout: 15_000 }, async t => {
		const child = spawn(process.execPath, ['-e', `
const { spawn } = require('node:child_process');
${ignoresSignal ? 'process.on("SIGTERM", () => {});' : ''}
const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); process.send(process.pid); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
child.on('message', pid => process.send(pid));
setInterval(() => {}, 1000);
`], { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
		const ready = new Promise<number>(resolveReady => child.once('message', pid => resolveReady(Number(pid))));
		const run = new ProcessRun(repository, undefined, 100);
		t.after(async () => { await run.close(); });
		await run.own(child);
		const descendant = await ready;
		await run.stop('SIGTERM');
		for (const pid of [child.pid!, descendant]) assert.equal(await isAlive(pid), false, `Leaked PID ${pid}`);
		await assert.rejects(run.command(process.execPath, ['-e', 'throw Error("unexpected command")'], process.env), /refusing to start/);
	});
}

test('command completion cleans helpers that outlive their root', { skip: process.platform === 'win32', timeout: 15_000 }, async t => {
	const directory = await mkdtemp(join(repository, 'test/.process-command-'));
	const marker = join(directory, 'pid');
	const run = new ProcessRun(repository);
	t.after(async () => { await run.close(); await rm(directory, { recursive: true, force: true }); });
	const result = await run.command(process.execPath, ['-e', `
const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const child = spawn(process.execPath, ['-e', 'process.send(process.pid); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
child.once('message', pid => { writeFileSync(${JSON.stringify(marker)}, String(pid)); process.exit(0); });
`], process.env);
	assert.equal(result.code, 0);
	const pid = Number(await readFile(marker, 'utf8'));
	assert.equal(await isAlive(pid), true, 'The fixture must leave its helper running');
	await run.close();
	assert.equal(await isAlive(pid), false);
});

for (const rootExits of [false, true]) {
	test(`a supervisor cleans detached registered resources after its worker exits (resource root exits: ${rootExits})`, { skip: process.platform === 'win32', timeout: 20_000 }, async t => {
		const directory = await mkdtemp(join(repository, 'test/.process-owner-'));
		t.after(() => rm(directory, { recursive: true, force: true }));
		const marker = join(directory, 'pid');
		const worker = join(directory, 'worker.ts');
		await writeFile(worker, `
import { execFile, spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { registerRunResource } from ${JSON.stringify(join(repository, 'build/processes.ts'))};
const resource = await registerRunResource();
const child = spawn(process.execPath, ['-e', ${JSON.stringify(rootExits ? `
const { spawn } = require('node:child_process');
const helper = spawn(process.execPath, ['-e', 'process.send(process.pid); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
helper.once('message', pid => process.send(pid));
process.once('message', () => process.exit(0));
` : 'setInterval(() => {}, 1000)')}], { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
const helper = ${rootExits} ? new Promise(resolve => child.once('message', resolve)) : Promise.resolve(child.pid);
await resource.process(child);
await writeFile(${JSON.stringify(marker)}, String(await helper));
if (${rootExits}) {
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.send('exit');
  await exited;
}
process.exit(0);
`);
		const run = new ProcessRun(repository, directory);
		let pid: number | undefined;
		t.after(async () => { await run.close(); if (pid && await isAlive(pid)) process.kill(pid, 'SIGKILL'); });
		const result = await run.command(process.execPath, [worker], { ...process.env, ASH_SMOKE_RUN_DIRECTORY: directory });
		assert.equal(result.code, 0);
		pid = Number(await readFile(marker, 'utf8'));
		await run.close();
		assert.equal(await isAlive(pid), false);
	});
}

async function isAlive(pid: number): Promise<boolean> {
	try { const { stdout } = await promisify(execFile)('ps', ['-p', String(pid), '-o', 'stat=']); return !stdout.trim().startsWith('Z'); }
	catch (error) { if (error.code === 1) return false; throw error; }
}


test('owned command groups run and clean up without permission to execute ps', { skip: process.platform === 'win32' }, async t => {
	const directory = await mkdtemp(join(tmpdir(), 'ash-process-preflight-'));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const denied = join(directory, 'ps');
	await writeFile(denied, '#!/bin/sh\nexit 0\n');
	await chmod(denied, 0o600);
	const marker = join(directory, 'started');
	const source = `
import { ProcessRun } from ${JSON.stringify(pathToFileURL(join(repository, 'build/processes.ts')).href)};
const run = new ProcessRun(process.cwd());
try {
  const result = await run.command(process.execPath, ['-e', ${JSON.stringify("require('node:fs').writeFileSync(process.argv[1], 'started')")}, ${JSON.stringify(marker)}], process.env);
  if (result.code !== 0) throw new Error('Command failed');
} finally {
  await run.close();
}
console.log('owned-group-without-ps');
`;
	const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', source], {
		cwd: repository, env: { ...process.env, PATH: directory }, timeout: 10_000,
	});
	assert.match(stdout, /owned-group-without-ps/u);
	assert.equal(await readFile(marker, 'utf8'), 'started');
});
