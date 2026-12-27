import assert from 'node:assert/strict';
import childProcess, { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import test, { afterEach, beforeEach, mock, type TestContext } from 'node:test';

import { prepareAppServer, relativeWatchedDirectory, shouldRebuildAppServer, shouldRebuildWorkspaceManifest, watchAppServer } from './appServer.ts';
import { nativeExtensions, isNativeExtensionSource, languageExtensions, languageSourceFilter } from './sourceLayout.ts';
import { pythonCommand } from '../python.ts';
import { ProcessRun } from '../processes.ts';

const repositoryRoot = resolve(import.meta.dirname, '../..');
const protocolDirectories = ['app-server-protocol', 'protocol', 'queue-contract'].map(name => join(repositoryRoot, 'crates', name));

beforeEach(() => {
	// These tests provide in-memory ChildProcesses for build outcomes. Exercise
	// command selection without starting an OS supervisor around those fake children;
	// real descendant ownership is covered by the process runner's integration tests.
	mock.method(ProcessRun.prototype, 'command', async (command: string, args: readonly string[], environment: NodeJS.ProcessEnv, _capture = false, stdin: 'ignore' | 'inherit' = 'inherit') => {
		const child = childProcess.spawn(command, [...args], { cwd: repositoryRoot, env: environment, stdio: [stdin, 'inherit', 'inherit'], windowsHide: true });
		return new Promise<{ code: number; output: string; }>((resolveExit, reject) => {
			child.once('error', reject);
			child.once('close', (code: number | null) => resolveExit({ code: code ?? 1, output: '' }));
		});
	});
	mock.method(ProcessRun.prototype, 'close', async () => { });
});
afterEach(() => mock.restoreAll());

test('a source batch logs one build ID and passes its relative trigger paths to the publisher', async t => {
	const completed = Promise.withResolvers<void>();
	const events: { event: string; detail: object; }[] = [];
	let context: { buildId: string; files: string[]; reason: string; } | undefined;
	let contextFile: string | undefined;
	mockProtocolDirectories(t);
	const save = mockSourceChanges(t);
	t.mock.method(childProcess, 'spawn', (_command: string, _args: readonly string[], options: { env: NodeJS.ProcessEnv; }) => {
		contextFile = options.env.ASH_DEV_BUILD_CONTEXT_FILE;
		assert.ok(contextFile);
		context = JSON.parse(fs.readFileSync(contextFile, 'utf8'));
		const child = new ChildProcess();
		setImmediate(() => child.emit('close', 0, null));
		return child;
	});
	syncBuiltinESMExports();
	const stop = await watchAppServer({ skipInitial: true, onDidBuild: async () => completed.resolve(), log: (event, detail) => events.push({ event, detail }) });
	t.after(stop);
	save('app-server/src/startup.rs');
	save('app-server/src/startup.rs');
	save('worktree/src/manager.rs');
	save('src/main.rs', false, 'remote-server');
	await completed.promise;
	assert.deepEqual(context?.files, ['crates/app-server/src/startup.rs', 'crates/worktree/src/manager.rs', 'remote-server/src/main.rs']);
	assert.equal(context?.reason, 'source-change');
	assert.deepEqual(events.filter(value => value.event !== 'Build watcher started').map(value => ({ event: value.event, buildId: (value.detail as { buildId: string; }).buildId })), [
		{ event: 'Build started', buildId: context!.buildId }, { event: 'Build completed', buildId: context!.buildId },
	]);
});

test('the watcher skips only known test edits for the selected runtime', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const completed = Promise.withResolvers<string[]>();
	const save = mockSourceChanges(t);
	mockProtocolDirectories(t);
	const read = fs.readFileSync;
	const known = 'ext/skills/src/selector_tests.rs';
	const runtime = 'generations/' + 'a'.repeat(64);
	let indexedRuntime = runtime;
	t.mock.method(fs, 'readFileSync', (file: string, encoding: BufferEncoding) => {
		if (file.endsWith('test-only.json')) return JSON.stringify({ runtime: indexedRuntime, files: ['crates/' + known, 'crates/demo/src/tests.rs'] });
		if (file.endsWith('current.json')) return JSON.stringify({ version: 3, runtime });
		return read(file, encoding);
	});
	t.mock.method(childProcess, 'spawn', () => {
		const child = new ChildProcess();
		setImmediate(() => child.emit('close', 0, null));
		return child;
	});
	syncBuiltinESMExports();
	const starts: object[] = [];
	const stop = await watchAppServer({
		skipInitial: true,
		log: (event, detail) => {
			if (event === 'Build started') starts.push(detail);
			if (event === 'Build completed') completed.resolve((detail as { files: string[]; }).files);
		},
	});
	t.after(stop);
	save(known);
	t.mock.timers.tick(250);
	assert.deepEqual(starts, []);
	save(known);
	save('demo/src/new_tests.rs');
	save('demo/src/included_tests.rs');
	save('demo/src/lib.rs');
	indexedRuntime = 'generations/' + 'b'.repeat(64);
	save('demo/src/tests.rs');
	t.mock.timers.tick(250);
	assert.deepEqual(await completed.promise, [
		'crates/demo/src/included_tests.rs',
		'crates/demo/src/lib.rs',
		'crates/demo/src/new_tests.rs',
		'crates/demo/src/tests.rs',
	]);
	assert.equal(starts.length, 1);
});

test('only implementation inputs of native extensions can bypass resource packaging', () => {
	for (const name of nativeExtensions) {
		assert.ok(isNativeExtensionSource('extensions/' + name + '/src/nested/command.rs'));
		assert.equal(isNativeExtensionSource('extensions/' + name + '/package.json'), false);
	}
	assert.ok(isNativeExtensionSource('extensions\\git\\src\\commands.rs'));
	assert.ok(isNativeExtensionSource('extensions/github/agent/tools.yaml'));
	for (const file of ['github/agent/other.yaml', 'github-authentication/src/lib.rs', 'debug-javascript/src/adapter-runtime.cjs', 'markdown-language-features/src/preview.js', 'git/Cargo.toml']) {
		assert.equal(isNativeExtensionSource('extensions/' + file), false);
	}
});

test('language publication only covers launch fields and bundled scripts', t => {
	const root = fs.mkdtempSync(join(tmpdir(), 'ash-language-source-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const write = (name: string, server: object) => {
		fs.mkdirSync(join(root, name), { recursive: true });
		fs.writeFileSync(join(root, name, 'package.json'), JSON.stringify({ name, ashLanguageServers: { servers: [server] } }));
	};
	write('rust', { id: 'rust-analyzer' });
	write('typescript-basics', { entrypoint: 'server.mjs' });
	const isLanguage = languageSourceFilter(root);
	write('rust', { id: 'rust-analyzer', initializeFromSettings: true, initializationOptions: {} });
	write('typescript-basics', { entrypoint: 'other.mjs' });
	assert.ok(isLanguage('extensions/rust/package.json'));
	assert.ok(isLanguage('extensions/typescript-basics/package.json'));
	assert.ok(isLanguage('extensions\\typescript-basics\\other.mjs'));
	assert.ok(!isLanguage('extensions/rust/queries/rust.scm'));
	write('rust', { id: 'other', initializeFromSettings: true });
	write('typescript-basics', { desktopCapability: 'other', entrypoint: 'other.mjs' });
	assert.ok(!isLanguage('extensions/rust/package.json'));
	assert.ok(!isLanguage('extensions/typescript-basics/package.json'));
	fs.writeFileSync(join(root, 'rust/package.json'), JSON.stringify({ name: 'rust' }));
	assert.ok(!isLanguage('extensions/rust/package.json'));
});

test('only the two product catalogs publish independently, without the host build callback', async t => {
	const completed = Promise.withResolvers<void>();
	const calls: string[][] = [];
	const save = mockSourceChanges(t);
	t.mock.method(childProcess, 'spawn', (_command: string, args: string[]) => {
		calls.push(args);
		const child = new ChildProcess();
		setImmediate(() => child.emit('close', 0, null));
		return child;
	});
	syncBuiltinESMExports();
	let publications = 0;
	const stop = await watchAppServer({
		skipInitial: true, onDidBuild: async () => { publications++; },
		log: event => { if (event === 'Build completed') completed.resolve(); },
	});
	t.after(stop);
	save('product-services/extensions-root.json', false, 'resources');
	save('extension-recommendations.json', false, 'resources');
	save('product-services\\offline-plugins.json', false, 'resources');
	await completed.promise;
	assert.equal(publications, 0);
	assert.deepEqual(calls, ['extension-recommendations', 'offline-plugins'].map(name => pythonCommand(['-B', 'build/desktop/develop.py', '--extension-only', name]).args));
});

test('language edits only publish the affected extensions, without the host build callback', async t => {
	const completed = Promise.withResolvers<void>();
	const calls: string[][] = [];
	const save = mockSourceChanges(t);
	t.mock.method(childProcess, 'spawn', (_command: string, args: string[]) => {
		calls.push(args);
		const child = new ChildProcess();
		setImmediate(() => child.emit('close', 0, null));
		return child;
	});
	syncBuiltinESMExports();
	let publications = 0;
	const stop = await watchAppServer({
		skipInitial: true, onDidBuild: async () => { publications++; },
		log: event => { if (event === 'Build completed') completed.resolve(); },
	});
	t.after(stop);
	save('package.json', false, 'extensions/rust');
	save('package.json', false, 'extensions/typescript-basics');
	save('server.mjs', false, 'extensions/typescript-basics');
	await completed.promise;
	assert.equal(publications, 0);
	assert.deepEqual(calls, ['rust', 'typescript-basics'].map(name => pythonCommand(['-B', 'build/desktop/develop.py', '--extension-only', name]).args));
});

test('native code and GitHub catalog edits bypass backend publication while a mixed save keeps it', async t => {
	const extension = Promise.withResolvers<void>();
	const runtime = Promise.withResolvers<void>();
	const calls: string[][] = [];
	mockProtocolDirectories(t);
	const save = mockSourceChanges(t);
	t.mock.method(childProcess, 'spawn', (_command: string, args: string[]) => {
		calls.push(args);
		const child = new ChildProcess();
		setImmediate(() => child.emit('close', 0, null));
		return child;
	});
	syncBuiltinESMExports();
	let publications = 0;
	const stop = await watchAppServer({
		skipInitial: true, onDidBuild: async () => { publications++; runtime.resolve(); },
		log: (event, detail) => {
			if (event === 'Build completed' && (detail as { mode?: string; }).mode === 'extension') extension.resolve();
		},
	});
	t.after(stop);
	save('src/commands.rs', false, 'extensions/git');
	save('src/timeline.rs', false, 'extensions/git');
	save('agent/tools.yaml', false, 'extensions/github');
	const helpers = [
		'ext/app-tools/verdict', 'ext/connectors/catalog', 'realtime-voice/policy', 'voice-agent/policy',
		'chatgpt/usage', 'glm/usage', 'kimi/usage', 'supergrok/usage',
	];
	for (const helper of helpers) save(`${helper}/src/main.rs`);
	await extension.promise;
	assert.equal(publications, 0);
	const names = ['chatgpt', 'app-tools', 'connectors', 'glm', 'kimi', 'realtime-voice', 'supergrok', 'voice-agent', 'git', 'github'];
	assert.deepEqual(calls, names.map(name => pythonCommand(['-B', 'build/desktop/develop.py', '--extension-only', name]).args));
	for (const helper of helpers) save(`${helper}/src/main.rs`);
	save('chatgpt/src/account.rs');
	save('src/commands.rs', false, 'extensions/git');
	save('ext/app-tools/src/tool.rs');
	save('ext/connectors/src/oauth.rs');
	save('voice-agent/src/session.rs');
	await runtime.promise;
	assert.equal(publications, 1);
	assert.deepEqual(calls[names.length], pythonCommand(['-B', 'build/desktop/develop.py', '--protocol-prepared']).args);
});

test('a PDF engine edit builds only the worker while a mixed save publishes the runtime', async t => {
	const completed = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
	const calls: string[][] = [];
	mockProtocolDirectories(t);
	const save = mockSourceChanges(t);
	t.mock.method(childProcess, 'spawn', (_command: string, args: string[]) => {
		calls.push(args);
		const child = new ChildProcess();
		setImmediate(() => child.emit('close', 0, null));
		return child;
	});
	syncBuiltinESMExports();
	let publications = 0;
	const stop = await watchAppServer({
		skipInitial: true,
		onDidBuild: async () => { publications++; completed[1].resolve(); },
		log: (event, detail) => {
			if (event === 'Build completed' && (detail as { mode?: string; }).mode === 'pdf-worker') completed[0].resolve();
		},
	});
	t.after(stop);
	save('pdf-worker/src/engine.rs');
	await completed[0].promise;
	assert.deepEqual(calls, [pythonCommand(['-B', 'build/desktop/develop.py', '--pdf-worker-only']).args]);
	assert.equal(publications, 0);
	save('pdf-worker/src/engine.rs');
	save('app-server/src/startup.rs');
	await completed[1].promise;
	assert.deepEqual(calls[1], pythonCommand(['-B', 'build/desktop/develop.py', '--protocol-prepared']).args);
	assert.equal(publications, 1);
});

test('Subsecond retries source errors and hands unsupported edits to normal publication', async t => {
	let patched = Promise.withResolvers<void>();
	const rejected = Promise.withResolvers<void>();
	const published = Promise.withResolvers<void>();
	const calls: string[] = [];
	mockProtocolDirectories(t);
	const save = mockSourceChanges(t);
	t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
		assert.deepEqual(args, pythonCommand(['-B', 'build/desktop/develop.py', '--protocol-prepared']).args);
		calls.push('publish');
		const child = new ChildProcess();
		setImmediate(() => child.emit('close', 0, null));
		return child;
	});
	syncBuiltinESMExports();
	let outcome: 'applied' | 'compile-error' | 'fallback' = 'applied';
	const stop = await watchAppServer({
		skipInitial: true,
		subsecond: {
			start: async () => { calls.push('start'); },
			build: async files => {
				assert.deepEqual(files, ['crates/app-server-diff/src/lib.rs']);
				calls.push('patch');
				return outcome;
			},
			disable: () => { calls.push('disable'); },
			stop: async () => { },
		},
		log: (event, detail) => {
			if ((detail as { mode?: string; }).mode !== 'subsecond') return;
			if (event === 'Build completed') patched.resolve();
			if (event === 'Build failed') rejected.resolve();
		},
		onDidBuild: async () => { published.resolve(); },
	});
	t.after(stop);
	save('app-server-diff/src/lib.rs');
	await patched.promise;
	assert.deepEqual(calls, ['start', 'patch']);
	outcome = 'compile-error';
	save('app-server-diff/src/lib.rs');
	await rejected.promise;
	assert.deepEqual(calls, ['start', 'patch', 'patch']);
	patched = Promise.withResolvers<void>();
	outcome = 'applied';
	save('app-server-diff/src/lib.rs');
	await patched.promise;
	outcome = 'fallback';
	save('app-server-diff/src/lib.rs');
	await published.promise;
	assert.deepEqual(calls, ['start', 'patch', 'patch', 'patch', 'patch', 'disable', 'publish']);
});

function mockProtocolDirectories(t: TestContext, directories = () => protocolDirectories) {
	return t.mock.method(childProcess, 'execFile', (_command: string, args: readonly string[], _options: object, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
		assert.deepEqual(args, pythonCommand(['-B', 'build/protocol/generate.py', '--source-directories']).args);
		setImmediate(() => callback(null, JSON.stringify(directories()), ''));
		return new ChildProcess();
	});
}

function mockSourceChanges(t: TestContext) {
	const listeners = new Map<string, (event: string, file: string) => void>();
	let revision = 0;
	t.mock.method(fs, 'statSync', () => ({ dev: 1, ino: 1, size: 1, mtimeMs: Date.now() + ++revision, ctimeMs: Date.now() + revision } as fs.Stats));
	t.mock.method(fs, 'watch', (...args: unknown[]) => {
		listeners.set(args[0] as string, args.at(-1) as (event: string, file: string) => void);
		return Object.assign(new EventEmitter(), { close() { } });
	});
	t.after(() => {
		t.mock.restoreAll();
		syncBuiltinESMExports();
	});
	return (file: string, workspaceManifest = false, sourceRoot = 'crates') => {
		const directory = workspaceManifest ? repositoryRoot : join(repositoryRoot, sourceRoot);
		const watched = workspaceManifest && process.platform === 'darwin' ? join(repositoryRoot, file) : directory;
		listeners.get(watched)!('change', file);
	};
}

function liveChild(reply: (id: number, mode: string) => object): ChildProcess {
	const child = new ChildProcess();
	const stdin = new PassThrough();
	const stdout = new PassThrough();
	Object.assign(child, { stdin, stdout });
	stdin.on('data', (chunk: Buffer) => {
		const request = JSON.parse(chunk.toString());
		stdout.write(`${JSON.stringify({ protocol_version: 1, id: request.id, ...reply(request.id, request.mode) })}\n`);
	});
	stdin.on('finish', () => setImmediate(() => child.emit('close', 0, null)));
	setImmediate(() => stdout.write(`${JSON.stringify({ protocol_version: 1, id: null, result: { event: 'ready' } })}\n`));
	return child;
}

for (const javascriptRuntime of ['host-provided-node', 'packaged-node'] as const) {
	for (const succeeds of [true, false]) {
		test(`${javascriptRuntime} startup ${succeeds ? 'waits for preparation before selecting the runtime' : 'rejects failed preparation without selecting an old runtime'}`, async t => {
			const commands: { command: string; args: string[]; }[] = [];
			t.after(() => {
				t.mock.restoreAll();
				syncBuiltinESMExports();
			});
			t.mock.method(childProcess, 'spawn', (command: string, args: readonly string[], options: { stdio: unknown; }) => {
				assert.deepEqual(options.stdio, ['ignore', 'inherit', 'inherit']);
				commands.push({ command, args: [...args] });
				const child = new ChildProcess();
				setImmediate(() => child.emit('close', succeeds ? 0 : 1, null));
				return child;
			});
			syncBuiltinESMExports();
			const preparation = prepareAppServer(javascriptRuntime);
			if (succeeds) await preparation;
			else await assert.rejects(preparation, /backend preparation exited with status 1/);
			const expected = javascriptRuntime === 'host-provided-node'
				? ['-B', 'build/desktop/develop.py', '--prepare']
				: ['-B', 'build/prepare.py', '--javascript-runtime', javascriptRuntime];
			assert.deepEqual(commands, [pythonCommand(expected)]);
		});
	}
}

test('cancelled preparation never starts a builder or selects a runtime', async t => {
	const cancellation = new AbortController();
	const reason = new Error('startup cancelled');
	cancellation.abort(reason);
	const spawn = t.mock.method(childProcess, 'spawn', () => { throw new Error('Cancelled preparation spawned a builder'); });
	t.after(() => {
		t.mock.restoreAll();
		syncBuiltinESMExports();
	});
	syncBuiltinESMExports();
	await assert.rejects(prepareAppServer('host-provided-node', cancellation.signal), error => error === reason);
	assert.equal(spawn.mock.callCount(), 0);
});

test('app-server watcher selects Rust sources and Cargo manifests', () => {
	assert.equal(shouldRebuildAppServer('crates/app-server/src/main.rs'), true);
	assert.equal(shouldRebuildAppServer('crates/app-server/build.rs'), true);
	assert.equal(shouldRebuildAppServer('crates/app-server/Cargo.toml'), true);
	assert.equal(shouldRebuildAppServer('Cargo.lock'), true);
	assert.equal(shouldRebuildAppServer('target/debug/ash-app-server'), false);
	assert.equal(shouldRebuildAppServer('target/debug/build/generated/out/schema.rs'), false);
	assert.equal(shouldRebuildAppServer('crate/target/debug/build/generated/out/schema.rs'), false);
	assert.equal(shouldRebuildAppServer('src/main.ts'), false);
	assert.equal(shouldRebuildAppServer('app-server-protocol/src/typescript_decoder.template.ts'), true);
	assert.equal(shouldRebuildAppServer('app-server-protocol/src/typescript_web.template.ts'), true);
	assert.equal(shouldRebuildAppServer('../.build/protocol/typescript/index.ts'), false);
});

for (const [source, javascriptRuntime, expected] of [
	['app-server-diff/src/lib.rs', 'host-provided-node', 'build/desktop/live.py'],
	['diff/src/lib.rs', 'host-provided-node', 'build/desktop/live.py'],
	['app-server-diff/Cargo.toml', 'host-provided-node', 'build/desktop/develop.py'],
	['app-server-diff/src/lib.rs', 'packaged-node', 'build/prepare.py'],
] as const) {
	test(`live mode routes ${source} in ${javascriptRuntime}`, async t => {
		const completed = Promise.withResolvers<void>();
		const commands: string[] = [];
		let reloads = 0;
		mockProtocolDirectories(t);
		const save = mockSourceChanges(t);
		t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
			commands.push(args[1]!);
			assert.equal(args.includes('--serve'), args[1] === 'build/desktop/live.py');
			if (args[1] === 'build/desktop/live.py') return liveChild((_id, mode) => {
				assert.equal(mode, source === 'diff/src/lib.rs' ? 'dependency' : 'functions');
				setImmediate(() => completed.resolve());
				return { result: { kind: 'function' } };
			});
			const child = new ChildProcess();
			setImmediate(() => child.emit('close', 0, null));
			return child;
		});
		syncBuiltinESMExports();
		const stop = await watchAppServer({
			skipInitial: true, javascriptRuntime,
			environment: { ASH_RUST_LIVE_DIRECTORY: resolve(repositoryRoot, '.build/test-live') },
			onDidBuild: async () => { reloads++; completed.resolve(); }
		});
		t.after(stop);
		save(source);
		await completed.promise;
		assert.equal(commands.at(-1), expected);
		assert.equal(reloads, expected === 'build/desktop/live.py' ? 0 : 1);
	});
}

test('a failed live compilation retains the host and retries the next save', async t => {
	const failed = Promise.withResolvers<void>();
	const retried = Promise.withResolvers<void>();
	let builds = 0;
	let spawns = 0;
	let reloads = 0;
	mockProtocolDirectories(t);
	const save = mockSourceChanges(t);
	t.mock.method(console, 'error', () => failed.resolve());
	t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
		assert.equal(args[1], 'build/desktop/live.py');
		spawns++;
		return liveChild(() => {
			if (++builds === 1) return { error: 'compiler rejected edit' };
			setImmediate(() => retried.resolve());
			return { result: { kind: 'function' } };
		});
	});
	syncBuiltinESMExports();
	const stop = await watchAppServer({
		skipInitial: true,
		environment: { ASH_RUST_LIVE_DIRECTORY: resolve(repositoryRoot, '.build/test-live') },
		onDidBuild: async () => { reloads++; }
	});
	t.after(stop);
	save('app-server-diff/src/lib.rs');
	await failed.promise;
	save('app-server-diff/src/lib.rs');
	await retried.promise;
	assert.equal(builds, 2);
	assert.equal(spawns, 1, 'compiler errors preserve the analysis session');
	assert.equal(reloads, 0);
});

test('live edits retry an outstanding full build before enabling module updates', async t => {
	const failed = Promise.withResolvers<void>();
	const completed = Promise.withResolvers<void>();
	let builds = 0;
	mockProtocolDirectories(t);
	const save = mockSourceChanges(t);
	t.mock.method(console, 'error', () => failed.resolve());
	t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
		assert.equal(args[1], 'build/desktop/develop.py');
		const succeeds = ++builds === 2;
		const child = new ChildProcess();
		setImmediate(() => { child.emit('close', succeeds ? 0 : 1, null); if (succeeds) completed.resolve(); });
		return child;
	});
	syncBuiltinESMExports();
	const stop = await watchAppServer({
		skipInitial: true,
		environment: { ASH_RUST_LIVE_DIRECTORY: resolve(repositoryRoot, '.build/test-live') }
	});
	t.after(stop);
	save('app-server/src/server/operations.rs');
	await failed.promise;
	save('app-server-diff/src/lib.rs');
	await completed.promise;
	assert.equal(builds, 2);
});

test('a dependency save retires the live session before rebuilding the backend', async t => {
	const served = Promise.withResolvers<void>();
	const rebuilt = Promise.withResolvers<void>();
	const commands: string[] = [];
	let session: ChildProcess | undefined;
	let retired = false;
	mockProtocolDirectories(t);
	const save = mockSourceChanges(t);
	t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
		commands.push(args[1]!);
		if (args[1] === 'build/desktop/live.py') {
			session = liveChild((_id, mode) => {
				setImmediate(() => served.resolve());
				return { result: { kind: mode === 'dependency' ? 'runtime' : 'function' } };
			});
			session.once('close', () => { retired = true; });
			return session;
		}
		assert.equal(retired, true, 'the semantic database must be retired first');
		const child = new ChildProcess();
		setImmediate(() => child.emit('close', 0, null));
		return child;
	});
	syncBuiltinESMExports();
	const stop = await watchAppServer({ skipInitial: true, environment: { ASH_RUST_LIVE_DIRECTORY: resolve(repositoryRoot, '.build/test-live') }, onDidBuild: async () => rebuilt.resolve() });
	t.after(stop);
	save('app-server-diff/src/lib.rs');
	await served.promise;
	save('diff/src/lib.rs');
	await rebuilt.promise;
	assert.deepEqual(commands, ['build/desktop/live.py', 'build/desktop/develop.py']);
});

test('saves consumed by a queued live batch cannot later trigger an empty backend rebuild', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const firstBuild = Promise.withResolvers<ChildProcess>();
	const served = Promise.withResolvers<void>();
	const commands: string[] = [];
	mockProtocolDirectories(t);
	const save = mockSourceChanges(t);
	t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
		commands.push(args[1]!);
		if (args[1] === 'build/desktop/live.py') {
			return liveChild(() => {
				setImmediate(() => served.resolve());
				return { result: { kind: 'function' } };
			});
		}
		const child = new ChildProcess();
		firstBuild.resolve(child);
		return child;
	});
	syncBuiltinESMExports();
	const stop = await watchAppServer({
		skipInitial: true,
		environment: { ASH_RUST_LIVE_DIRECTORY: resolve(repositoryRoot, '.build/test-live') }
	});
	t.after(stop);
	save('app-server/src/server.rs');
	t.mock.timers.tick(250);
	const backend = await firstBuild.promise;
	save('app-server-diff/src/lib.rs');
	t.mock.timers.tick(250);
	// The first timer has queued a batch; a second save starts another timer
	// before the running backend finishes and consumes both adapter saves.
	save('app-server-diff/src/projection.rs');
	backend.emit('close', 0, null);
	await served.promise;
	t.mock.timers.tick(250);
	// An unintended full rebuild first awaits the live child's EOF/close.
	// Let that lifecycle finish before checking for an extra backend spawn.
	await new Promise<void>(resolve => setImmediate(resolve));
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(commands, ['build/desktop/develop.py', 'build/desktop/live.py']);
});

for (const workspaceManifest of [false, true]) {
	test(`${workspaceManifest ? 'manifest' : 'source'} access notifications do not rebuild, while a write with preserved size and mtime does`, async t => {
		t.mock.timers.enable({ apis: ['setTimeout'] });
		const completed = Promise.withResolvers<void>();
		const commands: string[] = [];
		mockProtocolDirectories(t);
		const save = mockSourceChanges(t);
		const source = workspaceManifest ? 'Cargo.lock' : 'diff/src/lib.rs';
		const expected = workspaceManifest ? ['build/protocol/generate.py', 'build/desktop/develop.py'] : ['build/desktop/develop.py'];
		let changeTime = 1;
		t.mock.method(fs, 'statSync', () => ({ dev: 1, ino: 1, size: 12, mtimeMs: 1, ctimeMs: changeTime } as fs.Stats));
		t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
			commands.push(args[1]!);
			const child = new ChildProcess();
			setImmediate(() => child.emit('close', 0, null));
			return child;
		});
		syncBuiltinESMExports();
		const stop = await watchAppServer({ skipInitial: true, onDidBuild: async () => completed.resolve() });
		t.after(stop);
		save(source, workspaceManifest);
		t.mock.timers.tick(250);
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.deepEqual(commands, []);
		changeTime = Date.now() + 1;
		save(source, workspaceManifest);
		t.mock.timers.tick(250);
		await completed.promise;
		assert.deepEqual(commands, expected);
		save(source, workspaceManifest);
		t.mock.timers.tick(250);
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(commands.length, expected.length);
	});
}

test('app-server watcher excludes a custom Cargo target directory inside Rust sources', () => {
	const sourceRoot = join('/workspace', 'ash', 'crates');
	const customTarget = join(sourceRoot, '.cargo-cache');
	const ignored = relativeWatchedDirectory(sourceRoot, customTarget);
	assert.equal(ignored, '.cargo-cache');
	assert.equal(shouldRebuildAppServer('.cargo-cache/debug/build/codegen/out/generated.rs', ignored), false);
	assert.equal(shouldRebuildAppServer('app-server/src/main.rs', ignored), true);
	assert.equal(relativeWatchedDirectory(sourceRoot, join('/workspace', 'ash', 'target')), undefined);
});

test('workspace-root watcher accepts only canonical root manifests', () => {
	assert.equal(shouldRebuildWorkspaceManifest('Cargo.toml'), true);
	assert.equal(shouldRebuildWorkspaceManifest('Cargo.lock'), true);
	assert.equal(shouldRebuildAppServer('tui/src/lib.rs'), false);
	assert.equal(shouldRebuildAppServer('terminal/src/lib.rs'), false);
	assert.equal(shouldRebuildWorkspaceManifest('crates/tui/src/lib.rs'), false);
	assert.equal(shouldRebuildWorkspaceManifest('target/debug/build/generated/out/schema.rs'), false);
	assert.equal(shouldRebuildWorkspaceManifest('crates/app-server/Cargo.toml'), false);
});

test('macOS backend watching does not subscribe to the repository or its build caches', { skip: process.platform !== 'darwin' }, async t => {
	const paths: string[] = [];
	let closed = 0;
	t.mock.method(fs, 'watch', (file: string) => {
		paths.push(file);
		return Object.assign(new EventEmitter(), { close() { closed++; } });
	});
	t.after(() => {
		t.mock.restoreAll();
		syncBuiltinESMExports();
	});
	syncBuiltinESMExports();
	const stop = await watchAppServer({ skipInitial: true });
	t.after(stop);
	const extensions = Object.keys(JSON.parse(fs.readFileSync(join(repositoryRoot, 'build/source-layout.json'), 'utf8')).nativeExtensionBinaries);
	assert.deepEqual(new Set(paths), new Set(['crates', 'sdk/rust', 'remote-server', 'resources', ...[...extensions, ...languageExtensions].map(name => `extensions/${name}`), 'Cargo.toml', 'Cargo.lock'].map(file => join(repositoryRoot, file))));
	stop();
	assert.equal(closed, paths.length);
});

test('a failed subscription closes previously registered source watches', async t => {
	const failure = Object.assign(new Error('manifest unavailable'), { code: 'EACCES' });
	let opened = 0;
	let closed = 0;
	t.mock.method(fs, 'watch', () => {
		if (++opened === 3) throw failure;
		return Object.assign(new EventEmitter(), { close() { closed++; } });
	});
	t.after(() => {
		t.mock.restoreAll();
		syncBuiltinESMExports();
	});
	syncBuiltinESMExports();
	await assert.rejects(watchAppServer({ skipInitial: true }), error => error === failure);
	assert.equal(closed, 2);
});

test('watcher stops before the backend build when protocol generation fails', async (t) => {
	const commands: { command: string; args: string[]; }[] = [];
	const failure = Promise.withResolvers<string>();
	t.after(() => {
		t.mock.restoreAll();
		syncBuiltinESMExports();
	});
	mockProtocolDirectories(t);
	t.mock.method(fs, 'watch', () => Object.assign(new EventEmitter(), { close() { } }));
	t.mock.method(console, 'error', (message: string) => failure.resolve(message));
	t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
		commands.push({ command: _command, args: [...args] });
		const child = new ChildProcess();
		setImmediate(() => child.emit('close', 1, null));
		return child;
	});
	syncBuiltinESMExports();
	const stop = await watchAppServer();
	t.after(stop);
	assert.match(await failure.promise, /Protocol generation exited with status 1/);
	assert.deepEqual(commands, [pythonCommand(['-B', 'build/protocol/generate.py'])]);
});

test('workspace protocol watcher prepares on open and follows Cargo inputs without building the backend', async t => {
	const commands: string[] = [];
	const discover = mockProtocolDirectories(t);
	const save = mockSourceChanges(t);
	t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
		commands.push(args[1] ?? '');
		const child = new ChildProcess();
		setImmediate(() => child.emit('close', 0, null));
		return child;
	});
	syncBuiltinESMExports();
	let completed = Promise.withResolvers<string[]>();
	const stop = await watchAppServer({
		protocolOnly: true,
		log(event, detail, error) {
			if (error) completed.reject(error);
			if (event === 'Build completed') completed.resolve((detail as { files: string[]; }).files);
		},
	});
	t.after(stop);
	assert.deepEqual(await completed.promise, []);
	completed = Promise.withResolvers<string[]>();
	save('pdf-worker/src/lib.rs');
	save('app-server/src/startup.rs');
	save('app-server-protocol/src/protocol/registry.rs');
	assert.deepEqual(await completed.promise, ['crates/app-server-protocol/src/protocol/registry.rs']);
	completed = Promise.withResolvers<string[]>();
	save('other/Cargo.toml');
	assert.deepEqual(await completed.promise, ['crates/other/Cargo.toml']);
	assert.equal(discover.mock.callCount(), 2);
	assert.deepEqual(commands, Array(3).fill('build/protocol/generate.py'));
});

test('watcher invokes the Python backend builder after protocol generation', async (t) => {
	const commands: string[] = [];
	const failure = Promise.withResolvers<string>();
	t.after(() => {
		t.mock.restoreAll();
		syncBuiltinESMExports();
	});
	mockProtocolDirectories(t);
	t.mock.method(fs, 'watch', () => Object.assign(new EventEmitter(), { close() { } }));
	t.mock.method(console, 'error', (message: string) => failure.resolve(message));
	t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
		commands.push(args[1] ?? '');
		const child = new ChildProcess();
		setImmediate(() => child.emit('close', commands.length === 1 ? 0 : 1, null));
		return child;
	});
	syncBuiltinESMExports();
	const stop = await watchAppServer();
	t.after(stop);
	assert.match(await failure.promise, /backend build exited with status 1/);
	assert.deepEqual(commands, ['build/protocol/generate.py', 'build/desktop/develop.py']);
});

for (const succeeds of [true, false]) {
	test(`Web watcher ${succeeds ? 'selects the backend after a successful build' : 'keeps the backend when compilation fails'}`, async t => {
		const commands: string[][] = [];
		const completed = Promise.withResolvers<void>();
		let reloads = 0;
		t.after(() => {
			t.mock.restoreAll();
			syncBuiltinESMExports();
		});
		mockProtocolDirectories(t);
		t.mock.method(fs, 'watch', () => Object.assign(new EventEmitter(), { close() { } }));
		t.mock.method(console, 'error', (message: string) => {
			assert.match(message, /backend build exited with status 1/);
			completed.resolve();
		});
		t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
			commands.push([...args]);
			const child = new ChildProcess();
			setImmediate(() => child.emit('close', commands.length === 1 || succeeds ? 0 : 1, null));
			return child;
		});
		syncBuiltinESMExports();
		const stop = await watchAppServer({ javascriptRuntime: 'packaged-node', onDidBuild: async () => { reloads++; completed.resolve(); } });
		t.after(stop);
		await completed.promise;
		assert.deepEqual({ commands, reloads }, {
			commands: [pythonCommand(['-B', 'build/protocol/generate.py']).args, pythonCommand(['-B', 'build/prepare.py', '--javascript-runtime', 'packaged-node']).args],
			reloads: succeeds ? 1 : 0,
		});
	});
}

for (const javascriptRuntime of ['host-provided-node', 'packaged-node'] as const) {
	test(`${javascriptRuntime} business saves build the backend without exporting protocols`, async t => {
		const commands: string[][] = [];
		const completed = Promise.withResolvers<void>();
		mockProtocolDirectories(t);
		const save = mockSourceChanges(t);
		t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
			commands.push([...args]);
			const child = new ChildProcess();
			setImmediate(() => child.emit('close', 0, null));
			return child;
		});
		syncBuiltinESMExports();
		const stop = await watchAppServer({ skipInitial: true, javascriptRuntime, onDidBuild: async () => completed.resolve() });
		t.after(stop);
		save('app-server/src/server/operations.rs');
		await completed.promise;
		const expected = javascriptRuntime === 'packaged-node'
			? ['-B', 'build/prepare.py', '--javascript-runtime', 'packaged-node']
			: ['-B', 'build/desktop/develop.py', '--protocol-prepared'];
		assert.deepEqual(commands, [pythonCommand(expected).args]);
	});
}

test('a shared contract save survives a later business save in the same batch', async t => {
	const commands: string[] = [];
	const completed = Promise.withResolvers<void>();
	mockProtocolDirectories(t);
	const save = mockSourceChanges(t);
	t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
		commands.push(args[1]!);
		const child = new ChildProcess();
		setImmediate(() => child.emit('close', 0, null));
		return child;
	});
	syncBuiltinESMExports();
	const stop = await watchAppServer({ skipInitial: true, onDidBuild: async () => completed.resolve() });
	t.after(stop);
	save('queue-contract/src/lib.rs');
	save('app-server/src/server/operations.rs');
	await completed.promise;
	assert.deepEqual(commands, ['build/protocol/generate.py', 'build/desktop/develop.py']);
});

test('a Rust SDK save rebuilds the backend from its root SDK directory', async t => {
	const commands: string[] = [];
	const completed = Promise.withResolvers<void>();
	mockProtocolDirectories(t);
	const save = mockSourceChanges(t);
	t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
		commands.push(args[1]!);
		const child = new ChildProcess();
		setImmediate(() => child.emit('close', 0, null));
		return child;
	});
	syncBuiltinESMExports();
	const stop = await watchAppServer({ skipInitial: true, onDidBuild: async () => completed.resolve() });
	t.after(stop);
	save('src/runtime.rs', false, 'sdk/rust');
	await completed.promise;
	assert.deepEqual(commands, ['build/desktop/develop.py']);
});

test('a protocol save during an active backend build exports before the next build', async t => {
	const commands: string[] = [];
	const firstBuild = Promise.withResolvers<ChildProcess>();
	const completed = Promise.withResolvers<void>();
	let builds = 0;
	mockProtocolDirectories(t);
	const save = mockSourceChanges(t);
	t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
		commands.push(args[1]!);
		const child = new ChildProcess();
		if (commands.length === 1) firstBuild.resolve(child);
		else setImmediate(() => child.emit('close', 0, null));
		return child;
	});
	syncBuiltinESMExports();
	const stop = await watchAppServer({ skipInitial: true, onDidBuild: async () => { if (++builds === 2) completed.resolve(); } });
	t.after(stop);
	save('app-server/src/server/operations.rs');
	const backend = await firstBuild.promise;
	save('protocol/src/lib.rs');
	setTimeout(() => backend.emit('close', 0, null), 300);
	await completed.promise;
	assert.deepEqual(commands, ['build/desktop/develop.py', 'build/protocol/generate.py', 'build/desktop/develop.py']);
});

test('a manifest as the first save exports before building the backend', async t => {
	const commands: string[] = [];
	const completed = Promise.withResolvers<void>();
	mockProtocolDirectories(t);
	const save = mockSourceChanges(t);
	t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
		commands.push(args[1]!);
		const child = new ChildProcess();
		setImmediate(() => child.emit('close', 0, null));
		return child;
	});
	syncBuiltinESMExports();
	const stop = await watchAppServer({ skipInitial: true, onDidBuild: async () => completed.resolve() });
	t.after(stop);
	save('Cargo.lock', true);
	await completed.promise;
	assert.deepEqual(commands, ['build/protocol/generate.py', 'build/desktop/develop.py']);
});

test('failed dependency discovery blocks the backend and is retried on the next save', async t => {
	const commands: string[] = [];
	const failed = Promise.withResolvers<void>();
	const completed = Promise.withResolvers<void>();
	let discoveries = 0;
	const save = mockSourceChanges(t);
	t.mock.method(childProcess, 'execFile', (_command: string, _args: readonly string[], _options: object, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
		const error = ++discoveries === 1 ? new Error('invalid Cargo manifest') : null;
		setImmediate(() => callback(error, JSON.stringify(protocolDirectories), ''));
		return new ChildProcess();
	});
	t.mock.method(console, 'error', () => failed.resolve());
	t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
		commands.push(args[1]!);
		const child = new ChildProcess();
		setImmediate(() => child.emit('close', 0, null));
		return child;
	});
	syncBuiltinESMExports();
	const stop = await watchAppServer({ skipInitial: true, onDidBuild: async () => completed.resolve() });
	t.after(stop);
	save('app-server/src/server/operations.rs');
	await failed.promise;
	assert.deepEqual(commands, []);
	save('app-server/src/server/operations.rs');
	await completed.promise;
	assert.equal(discoveries, 2);
	assert.deepEqual(commands, ['build/protocol/generate.py', 'build/desktop/develop.py']);
});

test('failed protocol export is retried before a subsequent business build', async t => {
	const commands: string[] = [];
	const failed = Promise.withResolvers<void>();
	const completed = Promise.withResolvers<void>();
	mockProtocolDirectories(t);
	const save = mockSourceChanges(t);
	t.mock.method(console, 'error', () => failed.resolve());
	t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
		commands.push(args[1]!);
		const child = new ChildProcess();
		const code = commands.length === 1 ? 1 : 0;
		setImmediate(() => child.emit('close', code, null));
		return child;
	});
	syncBuiltinESMExports();
	const stop = await watchAppServer({ skipInitial: true, onDidBuild: async () => completed.resolve() });
	t.after(stop);
	save('app-server-protocol/src/lib.rs');
	await failed.promise;
	assert.deepEqual(commands, ['build/protocol/generate.py']);
	save('app-server/src/server/operations.rs');
	await completed.promise;
	assert.deepEqual(commands, ['build/protocol/generate.py', 'build/protocol/generate.py', 'build/desktop/develop.py']);
});

test('manifest changes refresh the protocol graph before new dependency saves', async t => {
	const commands: string[] = [];
	let directories = protocolDirectories;
	const discovery = mockProtocolDirectories(t, () => directories);
	const save = mockSourceChanges(t);
	let completed = Promise.withResolvers<void>();
	t.mock.method(childProcess, 'spawn', (_command: string, args: readonly string[]) => {
		commands.push(args[1]!);
		const child = new ChildProcess();
		setImmediate(() => child.emit('close', 0, null));
		return child;
	});
	syncBuiltinESMExports();
	const stop = await watchAppServer({ skipInitial: true, onDidBuild: async () => completed.resolve() });
	t.after(stop);
	save('app-server/src/server/operations.rs');
	await completed.promise;
	completed = Promise.withResolvers<void>();
	directories = [...directories, join(repositoryRoot, 'crates/new-contract')];
	save('Cargo.toml', true);
	await completed.promise;
	completed = Promise.withResolvers<void>();
	save('new-contract/src/lib.rs');
	await completed.promise;
	assert.equal(discovery.mock.callCount(), 2);
	assert.deepEqual(commands, ['build/desktop/develop.py', 'build/protocol/generate.py', 'build/desktop/develop.py', 'build/protocol/generate.py', 'build/desktop/develop.py']);
});
