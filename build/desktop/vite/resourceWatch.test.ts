import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createLogger, createServer, type HMRPayload } from 'vite';
import { localizationPlugin } from '../../resources/localization.ts';
import { artworkDirectories } from '../../resources/icons/artwork.ts';
import { browserExtensionRoots } from '../../builtin/extensions.ts';
import { browserExtensionsPlugin } from './extensionsPlugin.ts';
import { canReuseCommittedIcons, productIconsPlugin } from './productIconsPlugin.ts';

const repository = resolve(import.meta.dirname, '../../..');
const execute = promisify(execFile);

async function iconFixture(t: TestContext, minimal = false) {
	const root = await mkdtemp(join(tmpdir(), 'ash-resource-watch-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const sourceDirectory = join(root, 'icons');
	await cp(join(repository, 'resources/icons'), sourceDirectory, { recursive: true });
	if (minimal) {
		// Exercise the real compiler and both faces with its required variable glyphs.
		const names = new Set(['add', 'code', 'projects', 'clockface', 'ellipsis']);
		for (const directory of artworkDirectories) {
			for (const file of await readdir(join(sourceDirectory, directory))) {
				if (file.endsWith('.svg') && !names.has(file.slice(0, -4))) { await unlink(join(sourceDirectory, directory, file)); }
			}
		}
		const profilePath = join(sourceDirectory, 'font/sessions.json');
		const profile = JSON.parse(await readFile(profilePath, 'utf8'));
		for (const field of ['outlinedFills', 'outlineShapes', 'omitShapes', 'insetStrokes', 'sourceWidths', 'strokeWidths']) {
			profile[field] = Object.fromEntries(Object.entries(profile[field] ?? {}).filter(([name]) => names.has(name)));
		}
		profile.fixedBrands = profile.fixedBrands.filter((name: string) => names.has(name));
		const opticalSizes: Record<string, { shared?: string[]; aliases?: Record<string, string>; centerlines?: Record<string, string>; filledPaths?: Record<string, string>; }> = profile.opticalSizes;
		for (const optical of Object.values(opticalSizes)) {
			if (optical.shared) optical.shared = optical.shared.filter(name => names.has(name));
			optical.aliases = Object.fromEntries(Object.entries(optical.aliases ?? {}).filter(([name, target]) => names.has(name) && names.has(target)));
			optical.filledPaths = Object.fromEntries(Object.entries(optical.filledPaths ?? {}).filter(([name]) => names.has(name)));
			optical.centerlines = Object.fromEntries(Object.entries(optical.centerlines ?? {}).filter(([name]) => names.has(name)));
		}
		await writeFile(profilePath, JSON.stringify(profile));
	}
	return { root, sourceDirectory, outputFile: join(root, 'icons.ts'), fontDirectory: join(root, 'fonts') };
}

test('a clean checkout reuses both fonts until artwork, compiler inputs or outputs change', async t => {
	const root = await mkdtemp(join(tmpdir(), 'ash-committed-icons-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const git = (...args: string[]) => execute('git', args, { cwd: root, windowsHide: true });
	const svg = 'resources/icons/agent-window/verified.svg';
	const optical = ['resources/icons/agent-window/optical/16/copy.svg', 'resources/icons/agent-window/optical/32/skill.svg', 'resources/icons/agent-window/optical/40/slides.svg'];
	const font = 'src/ash/base/browser/ui/lxicons/lxicon-variable.woff2';
	const compiler = '.agents/skills/svg-icon-font/scripts/build_font.py';
	for (const path of [
		svg, ...optical, compiler, font, 'src/ash/base/browser/ui/lxicons/lxicon.woff2',
		'resources/icons/manifest.json', 'resources/icons/font/manifest.json', 'src/ash/base/common/lxiconsLibrary.ts',
	]) {
		await mkdir(dirname(join(root, path)), { recursive: true });
		await writeFile(join(root, path), 'original');
	}
	assert.equal(await canReuseCommittedIcons(root), false, 'no Git checkout');
	await git('init', '--quiet');
	await git('add', '.');
	await git('-c', 'user.name=Ash', '-c', 'user.email=ash@example.com', 'commit', '--no-gpg-sign', '-qm', 'icons');
	await writeFile(join(root, 'unrelated.ts'), 'edit');
	assert.equal(await canReuseCommittedIcons(root), true);
	const imported = join(root, 'resources/icons/agent-window/imported.svg');
	await writeFile(imported, 'new');
	assert.equal(await canReuseCommittedIcons(root), false, 'untracked import');
	await unlink(imported);
	for (const path of [compiler, font, svg, ...optical]) {
		await writeFile(join(root, path), 'changed');
		assert.equal(await canReuseCommittedIcons(root), false, path);
		await writeFile(join(root, path), 'original');
	}
	await unlink(join(root, svg));
	await git('add', svg);
	assert.equal(await canReuseCommittedIcons(root), false, 'staged deletion');
});

test('icon generation watches the font compiler and formatter inputs', async () => {
	const inputs = [join(repository, 'tsfmt.json'), join(repository, '.prettierrc.toml'), join(repository, 'build/format.ts'), join(repository, 'build/lib/generatedTypeScript.ts')];
	const watched: string[] = [];
	const watcher = Object.assign(new EventEmitter(), {
		add(path: string) {
			watched.push(path);
		},
	});
	const httpServer = new EventEmitter();
	const plugin = productIconsPlugin();
	const close = plugin.closeBundle;
	if (typeof close !== 'function') throw new Error('Missing plugin cleanup');
	try {
		plugin.configureServer({ watcher, httpServer, ws: { send() { } }, config: { logger: { error() { } } } });
		const scripts = join(repository, '.agents/skills/svg-icon-font/scripts');
		assert.ok(watched.includes(scripts));
		assert.ok(watched.includes(join(repository, 'build/resources/icons/artwork.ts')));
		assert.deepEqual(plugin.handleHotUpdate({ file: join(scripts, 'vifont.py') }), []);
		assert.deepEqual(plugin.handleHotUpdate({ file: join(repository, 'resources/icons/agent-window/optical/16/copy.svg') }), []);
		assert.deepEqual(plugin.handleHotUpdate({ file: join(repository, 'resources/icons/agent-window/optical/32/skill.svg') }), []);
		assert.deepEqual(plugin.handleHotUpdate({ file: join(repository, 'resources/icons/agent-window/optical/40/slides.svg') }), []);
		assert.equal(plugin.handleHotUpdate({ file: join(scripts, 'test_build_font.py') }), undefined);
		for (const file of inputs) {
			assert.ok(watched.includes(file));
			assert.deepEqual(plugin.handleHotUpdate({ file }), []);
		}
	} finally {
		await Reflect.apply(close, {}, []);
	}
	assert.equal(watcher.listenerCount('all'), 0);
});

test('all resource plugins remove subscriptions and cancel pending generation on shutdown', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const repository = resolve(import.meta.dirname, '../../..');
	const plugins = [
		{ create: localizationPlugin, path: join(repository, 'src/ash/feature.ts') },
		{ create: browserExtensionsPlugin, path: join(browserExtensionRoots[0]!, 'package.json') },
		{ create: productIconsPlugin, path: join(repository, 'resources/icons/ide/close.svg') },
	];
	for (const { create, path } of plugins) {
		for (const middleware of [false, true]) {
			const watcher = Object.assign(new EventEmitter(), { add() { } });
			const httpServer = middleware ? null : new EventEmitter();
			const server = {
				watcher,
				httpServer,
				ws: {
					send() {
						assert.fail('closed server received a reload');
					},
				},
				config: {
					logger: {
						error() {
							assert.fail('pending generation ran after close');
						},
					},
				},
			};
			// Repeated setup uses the same event emitter to detect retained subscriptions.
			for (let index = 0; index < 3; index++) {
				const plugin = create();
				assert.ok(typeof plugin.configureServer === 'function');
				assert.ok(typeof plugin.closeBundle === 'function');
				await Reflect.apply(plugin.configureServer, {}, [server]);
				assert.equal(watcher.listenerCount('all'), 1);
				watcher.emit('all', 'change', path);
				if (httpServer) {
					httpServer.emit('close');
				}
				Reflect.apply(plugin.closeBundle, {}, []);
				assert.equal(watcher.listenerCount('all'), 0);
				assert.equal(httpServer?.listenerCount('close') ?? 0, 0);
				t.mock.timers.tick(100);
			}
		}
	}
});

test('Vite middleware server closes the icon watcher through the plugin lifecycle', async t => {
	const fixture = await iconFixture(t, true);
	const { root } = fixture;
	await writeFile(join(root, 'package.json'), '{"type":"module"}');
	const server = await createServer({
		configFile: false,
		root,
		plugins: [productIconsPlugin(fixture)],
		server: { middlewareMode: true, watch: null },
		optimizeDeps: { noDiscovery: true, include: [] },
	});
	t.after(() => server.close());
	assert.equal(server.httpServer, null);
	assert.ok(server.watcher.listenerCount('all') > 0);
	await server.close();
	assert.equal(server.watcher.listenerCount('all'), 0);
});

test('failed resource preparation during a Vite restart keeps HTTP available and source repair recovers', { timeout: 90_000 }, async t => {
	const fixture = await iconFixture(t, true);
	await writeFile(join(fixture.root, 'index.html'), '<html><body>Resource server is available</body></html>');
	const events = new EventEmitter();
	const logger = createLogger('silent');
	logger.error = message => { events.emit('failure', message); };
	const server = await createServer({
		configFile: false, root: fixture.root, customLogger: logger,
		plugins: [productIconsPlugin({ ...fixture, debounceMilliseconds: 5 })],
		server: { host: '127.0.0.1', port: 0 },
		optimizeDeps: { noDiscovery: true, include: [] },
	});
	t.after(() => server.close());
	server.ws.send = (message: HMRPayload | string) => {
		if (typeof message !== 'string' && message.type === 'full-reload') { events.emit('reload'); }
	};
	await server.listen();
	const httpServer = server.httpServer!;
	const failed = once(events, 'failure');
	const broken = join(fixture.sourceDirectory, 'ide/ellipsis.svg');
	await writeFile(broken, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="url(#gradient)" d="M2 2H14V14H2Z"/></svg>');
	server.watcher.emit('all', 'change', broken);
	assert.match(String((await failed)[0]), /gradients|external resources/);
	try {
		await server.restart();
	} catch (error) {
		assert.match(String(error), /gradients|external resources/);
	}
	assert.equal(server.httpServer, httpServer, 'a failed replacement must retain the previous server');
	assert.equal(httpServer.listening, true, 'resource errors must not leave a live process with a closed port');
	const address = httpServer.address();
	assert.ok(address && typeof address !== 'string');
	const origin = `http://127.0.0.1:${address.port}`;
	assert.match(await (await fetch(origin)).text(), /Resource server is available/);
	const repaired = once(events, 'reload');
	await writeFile(broken, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="none" stroke="#000" d="M2 2H14V14H2Z"/></svg>');
	server.watcher.emit('all', 'change', broken);
	await repaired;
	assert.equal(httpServer.listening, true, 'source repair must recover without manually restarting the task');
	assert.match(await (await fetch(origin)).text(), /Resource server is available/);
});

test('SVG imports rebuild both real WOFF2 faces and the catalog, preserve last good outputs on failure, and recover', { timeout: 180_000 }, async t => {
	const fixture = await iconFixture(t, true);
	const events = new EventEmitter();
	const reloads: unknown[] = [];
	async function nextReload(): Promise<unknown[]> {
		const controller = new AbortController();
		try {
			return await Promise.race([
				once(events, 'reload', { signal: controller.signal }),
				once(events, 'failure', { signal: controller.signal }).then(([message]) => {
					throw new Error(String(message));
				}),
			]);
		} finally {
			controller.abort();
		}
	}
	const plugin = productIconsPlugin({ ...fixture, debounceMilliseconds: 5 });
	const close = plugin.closeBundle;
	assert.equal(typeof close, 'function');
	if (typeof close !== 'function') throw new Error('Missing plugin cleanup');
	const logger = createLogger('silent');
	logger.error = message => {
		events.emit('failure', message);
	};
	const server = await createServer({
		configFile: false,
		root: fixture.root,
		customLogger: logger,
		plugins: [plugin],
		server: { host: '127.0.0.1', port: 0 },
		optimizeDeps: { noDiscovery: true, include: [] },
	});
	t.after(() => server.close());
	server.ws.send = (message: HMRPayload | string) => {
		if (typeof message !== 'string' && message.type === 'full-reload') {
			reloads.push(message);
			events.emit('reload', message);
		}
	};
	await server.listen();
	// Initial discovery ignores existing files; wait for the source subscription
	// before importing SVGs, even if the watcher's ready event already fired.
	const subscribed = () => ['add.svg', 'code.svg', 'projects.svg', 'clockface.svg'].every(name => server.watcher.getWatched()[join(fixture.sourceDirectory, 'ide')]?.includes(name));
	const watchDeadline = Date.now() + 10_000;
	while (!subscribed() && Date.now() < watchDeadline) await delay(20);
	assert.ok(subscribed(), 'The SVG source directory must be watched before imports');
	const original = JSON.parse(await readFile(join(fixture.sourceDirectory, 'font/manifest.json'), 'utf8'));
	const paths = [
		fixture.outputFile,
		join(fixture.sourceDirectory, 'font/manifest.json'),
		join(fixture.sourceDirectory, 'manifest.json'),
		...['lxicon.woff2', 'lxicon-variable.woff2'].map(name => join(fixture.fontDirectory, name)),
	];
	const contents = () => Promise.all(paths.map(path => readFile(path)));
	const first = join(fixture.sourceDirectory, 'ide/watch-first.svg');
	const second = join(fixture.sourceDirectory, 'ide/watch-second.svg');
	const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="none" stroke="#000" d="M2 2H14V14H2Z"/></svg>';
	const imported = nextReload();
	const agentFirst = join(fixture.sourceDirectory, 'agent-window/watch-first.svg');
	const agentSecond = join(fixture.sourceDirectory, 'agent-window/watch-second.svg');
	const agentSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><path fill="none" stroke="#000" d="M3 3H17V17H3Z"/></svg>';
	const colored = svg.replace('fill="none"', 'fill="#e53c43"');
	await Promise.all([writeFile(first, svg), writeFile(second, colored), writeFile(agentFirst, agentSvg), writeFile(agentSecond, agentSvg.replace('fill="none"', 'fill="#e53c43"'))]);
	assert.deepEqual((await imported)[0], { type: 'full-reload' });
	const manifest = JSON.parse(await readFile(paths[1]!, 'utf8'));
	for (const [id, codepoint] of Object.entries(original.codepoints)) assert.equal(manifest.codepoints[id], codepoint);
	assert.equal(parseInt(manifest.codepoints['watch-first'], 16), Math.max(...Object.values(original.codepoints).map(value => parseInt(String(value), 16))) + 1);
	assert.equal(parseInt(manifest.codepoints['watch-second'], 16), parseInt(manifest.codepoints['watch-first'], 16) + 1);
	assert.equal(manifest.color['16']['watch-second'], 'Source solid colors or opacity');
	assert.match(await readFile(fixture.outputFile, 'utf8'), /watchFirst: registerLxicon\("watch-first", 0x[\da-f]+\)/);
	const python = join(repository, '.build/product-icon-font/venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
	const { stdout } = await execute(python, [
		'-c',
		'import json,sys; from fontTools.ttLib import TTFont; fonts=[TTFont(path) for path in sys.argv[1:]]; print(json.dumps([{ "cmap": font.getBestCmap(), "colors": [record.BaseGlyph for record in font["COLR"].table.BaseGlyphList.BaseGlyphPaintRecord] } for font in fonts]))',
		...paths.slice(3),
	]);
	for (const font of JSON.parse(stdout)) {
		assert.equal(font.cmap[parseInt(manifest.codepoints['watch-first'], 16)], 'watch-first');
		assert.equal(font.cmap[parseInt(manifest.codepoints['watch-second'], 16)], 'watch-second');
		assert.ok(font.colors.includes('watch-second'));
	}
	for (const file of [first, fixture.outputFile, ...paths.slice(3)]) assert.deepEqual(plugin.handleHotUpdate({ file }), []);
	assert.equal(plugin.handleHotUpdate({ file: join(fixture.root, 'unrelated.ts') }), undefined);

	const before = await contents();
	const edited = nextReload();
	await writeFile(first, svg.replace('H14', 'H12'));
	await edited;
	const after = await contents();
	assert.deepEqual(after[0], before[0], 'an outline-only edit keeps the catalog');
	assert.notDeepEqual(after[3], before[3], 'the IDE face must rebuild even when the catalog stays unchanged');
	assert.deepEqual(after[4], before[4], 'IDE edits must preserve the Sessions face');
	const modified = await Promise.all(paths.map(async path => (await stat(path)).mtimeMs));
	await plugin.config();
	assert.deepEqual(await Promise.all(paths.map(async path => (await stat(path)).mtimeMs)), modified, 'a no-op build must not rewrite watched outputs');

	const broken = agentFirst;
	const failed = once(events, 'failure');
	await writeFile(broken, agentSvg.replace('fill="none"', 'fill="url(#gradient)"'));
	assert.match(String((await failed)[0]), /gradients|external resources/);
	assert.deepEqual(await contents(), after, 'failed conversion must not publish any partial catalog or font');
	assert.equal(reloads.length, 2, 'failed conversion must not refresh the renderer');

	const recovered = nextReload();
	await Promise.all([writeFile(broken, agentSvg), unlink(second), unlink(agentSecond)]);
	await recovered;
	assert.doesNotMatch(await readFile(fixture.outputFile, 'utf8'), /watchSecond/);
	assert.equal(JSON.parse(await readFile(paths[1]!, 'utf8')).codepoints['watch-second'], manifest.codepoints['watch-second'], 'removed codepoints stay reserved');
	assert.equal(reloads.length, 3);

	const shared = await contents();
	const override = join(fixture.sourceDirectory, 'agent-window/ellipsis.svg');
	const redrawn = nextReload();
	await writeFile(override, agentSvg);
	await redrawn;
	const updated = await contents();
	assert.deepEqual(updated[0], shared[0]);
	assert.deepEqual(updated[3], shared[3], 'Sessions artwork preserves the IDE font');
	assert.notDeepEqual(updated[1], shared[1], 'the source fingerprints include Sessions artwork');
	assert.notDeepEqual(updated[4], shared[4], 'Sessions artwork must rebuild the window font');

	const compactReload = nextReload();
	await writeFile(join(fixture.sourceDirectory, 'agent-window/optical/16/ellipsis.svg'), svg);
	await compactReload;
	const compact = await contents();
	assert.deepEqual(compact[0], updated[0], 'an optical drawing keeps the same icon ID');
	assert.deepEqual(compact[3], updated[3], 'the IDE keeps its own 16px glyph');
	assert.notDeepEqual(compact[4], updated[4], 'the Agent font picks up its 16px drawing');
});
