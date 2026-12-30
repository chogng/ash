import assert from 'node:assert/strict';
import { mkdir, mkdtempDisposable, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'mocha';
import { createShellCommandService } from '../../electron-main/nativeHostMainService.js';

const windows = process.platform === 'win32';
const installer = windows ? 'install.ps1' : 'install.sh';

test('concurrent installs share the managed launcher and maintenance forwards only the requested operation', async () => {
	await using temp = await mkdtempDisposable(join(tmpdir(), 'ash cli '));
	const bin = join(temp.path, 'command directory');
	await mkdir(bin);
	const launcher = join(bin, windows ? 'ash-launcher.exe' : 'ash');
	const env = { ...process.env, ASH_BIN_DIR: bin, PATH: '' };
	if (windows) {
		// Use a local Node executable as the test adapter and print its argv before it loads a script.
		const adapter = join(temp.path, 'adapter.cjs');
		await writeFile(adapter, "console.log(process.argv.slice(1).map(arg => require('node:path').basename(arg)).join(' ')); process.exit(0);");
		Object.assign(env, { TEST_NODE: process.execPath, NODE_OPTIONS: `--require=${JSON.stringify(adapter)}`, PSModulePath: temp.path });
		await writeFile(join(temp.path, installer), [
			'$ErrorActionPreference = "Stop"',
			'$null = Get-FileHash -Algorithm SHA256 -LiteralPath $PSCommandPath',
			'Copy-Item -LiteralPath $env:TEST_NODE -Destination (Join-Path $env:ASH_BIN_DIR "ash-launcher.exe")',
			'Set-Content -LiteralPath (Join-Path $env:ASH_BIN_DIR "ash-launcher.json") -Value "{}"',
			'Add-Content -LiteralPath (Join-Path $env:ASH_BIN_DIR "runs") -Value "install"',
		].join('\n'));
	} else {
		const target = join(temp.path, 'current', 'bin', 'ash');
		await mkdir(join(temp.path, 'current', 'bin'), { recursive: true });
		await writeFile(target, '#!/bin/sh\necho "$@"\n', { mode: 0o755 });
		Object.assign(env, { TEST_CLI: target });
		await writeFile(join(temp.path, installer), '/bin/ln -s "$TEST_CLI" "$ASH_BIN_DIR/ash"\necho install >> "$ASH_BIN_DIR/runs"\n');
	}
	const host = createShellCommandService(temp.path, env);
	assert.equal(await host.resolveShellCommand(), undefined);
	assert.deepEqual(await Promise.all([host.installShellCommand(), host.installShellCommand()]), [launcher, launcher]);
	assert.equal((await readFile(join(bin, 'runs'), 'utf8')).trim(), 'install');
	assert.equal(await host.resolveShellCommand(), launcher);
	assert.equal(await host.updateShellCommand(), 'update');
	assert.equal(await host.uninstallShellCommand(), 'uninstall');
	assert.equal(await host.uninstallShellCommand(true), 'uninstall --purge');
	const other = createShellCommandService(temp.path, { ...env, ASH_BIN_DIR: join(temp.path, 'another install'), PATH: bin });
	assert.equal(await other.resolveShellCommand(), undefined);
	await assert.rejects(other.uninstallShellCommand(true), /No managed Ash CLI installation/);
});

test('a preserved foreign launcher cannot be reported as installed or used for maintenance', async () => {
	await using temp = await mkdtempDisposable(join(tmpdir(), 'ash-cli-conflict-'));
	const command = join(temp.path, windows ? 'ash.cmd' : 'ash');
	await writeFile(command, 'unrelated');
	await writeFile(join(temp.path, installer), 'exit 0\n');
	const host = createShellCommandService(temp.path, { ...process.env, ASH_BIN_DIR: temp.path, PATH: '' });
	assert.equal(await host.resolveShellCommand(), undefined);
	await assert.rejects(host.installShellCommand(), /No managed Ash CLI launcher/);
	await assert.rejects(host.updateShellCommand(), /No managed Ash CLI installation/);
	await assert.rejects(host.uninstallShellCommand(), /No managed Ash CLI installation/);
	assert.equal(await readFile(command, 'utf8'), 'unrelated');
});

test('a launcher with no runnable CLI does not suppress the install prompt', async () => {
	await using temp = await mkdtempDisposable(join(tmpdir(), 'ash-cli-broken-'));
	if (windows) {
		await writeFile(join(temp.path, 'ash-launcher.json'), '{}');
		await mkdir(join(temp.path, 'ash-launcher.exe'));
	} else {
		const target = join(temp.path, 'current', 'bin', 'ash');
		await mkdir(join(temp.path, 'current', 'bin'), { recursive: true });
		await writeFile(target, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
		await symlink(target, join(temp.path, 'ash'));
	}
	const host = createShellCommandService(temp.path, { ...process.env, ASH_BIN_DIR: temp.path, PATH: '' });
	assert.equal(await host.resolveShellCommand(), undefined);
});
