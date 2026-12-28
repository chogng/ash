import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { buildMetricsPlugin } from './buildMetricsPlugin.ts';
import { desktopStartupChunks, rendererOutput } from './rendererOutput.ts';

test('Desktop startup groups shared modules without pulling registrations or lazy features into the splash', async () => {
	const desktop = 'fixture/workbench/electron-browser/desktop.main.ts';
	const modules = new Map([
		['splash', `globalThis.open = () => import('${desktop}'); globalThis.later = () => import('lazy');`],
		[desktop, "import { a } from 'a'; import { b } from 'b'; globalThis.register(a, b);"],
		['lazy', "import { a } from 'a'; globalThis.feature(a);"],
		['a', 'export const a = globalThis.a();'],
		['b', 'export const b = globalThis.b();'],
	]);
	const result = await build({
		configFile: false, logLevel: 'silent',
		plugins: [desktopStartupChunks(), {
			name: 'fixture',
			resolveId(id) { return modules.has(id) ? '\0/' + id : undefined; },
			load(id) { return modules.get(id.slice(2)); },
		}],
		build: { write: false, rolldownOptions: { input: 'splash', output: rendererOutput } },
	});
	assert.ok(!Array.isArray(result) && 'output' in result);
	const chunks = result.output.filter(output => output.type === 'chunk');
	const containing = (id: string) => {
		const chunk = chunks.find(chunk => chunk.moduleIds.includes('\0/' + id));
		assert.ok(chunk, id);
		return chunk;
	};
	assert.equal(containing('a'), containing('b'));
	assert.notEqual(containing('splash'), containing(desktop));
	assert.notEqual(containing('lazy'), containing(desktop));
	assert.ok(!containing('splash').imports.includes(containing('a').fileName));
});

test('keeps generated App Server schema modules separate from the decoder and shared renderer code', async () => {
	const decoder = 'fixture/.build/protocol/typescript/AppServerProtocolDecoder.ts';
	const schemas = [0, 1, 2].map(index => `fixture/.build/protocol/typescript/AppServerProtocolSchema${index}.ts`);
	const sharedService = 'fixture/sharedService.ts';
	const source = `import { schema } from '${decoder}';\nimport { service } from '${sharedService}';\nglobalThis.fixture = [schema, service];`;
	const result = await build({
		configFile: false,
		logLevel: 'silent',
		plugins: [desktopStartupChunks(), {
			name: 'fixture',
			resolveId(id) { return id === 'browser-entry' || id === 'desktop-entry' || id === decoder || id === sharedService || schemas.includes(id) ? `\0/${id}` : undefined; },
			load(id) {
				if (id === '\0/browser-entry' || id === '\0/desktop-entry') return source;
				if (id === `\0/${decoder}`) return schemas.map((schema, index) => `import { definitions as definitions${index} } from '${schema}';`).join('\n') + '\nexport const schema = [definitions0, definitions1, definitions2];';
				const index = schemas.findIndex(schema => id === `\0/${schema}`);
				if (index >= 0) return `export const definitions = ${JSON.stringify(String(index).repeat(200_000))};`;
				if (id === `\0/${sharedService}`) return `export const service = ${JSON.stringify('v'.repeat(80_000))};`;
				return undefined;
			},
		}, buildMetricsPlugin()],
		build: { write: false, rolldownOptions: { input: { browser: 'browser-entry', desktop: 'desktop-entry' }, output: rendererOutput } },
	});
	assert.ok(!Array.isArray(result) && 'output' in result);
	const chunks = result.output.filter(output => output.type === 'chunk');
	const protocol = chunks.find(chunk => chunk.fileName.startsWith('assets/app-server-protocol-'));
	assert.ok(protocol);
	assert.deepEqual(Object.keys(protocol.modules), [`\0/${decoder}`]);
	const schemaChunks = chunks.filter(chunk => chunk.fileName.startsWith('assets/AppServerProtocolSchema'));
	assert.equal(schemaChunks.length, schemas.length);
	assert.deepEqual(schemaChunks.flatMap(chunk => Object.keys(chunk.modules)).sort(), schemas.map(schema => `\0/${schema}`).sort());
	assert.ok(schemaChunks.every(chunk => Object.keys(chunk.modules).length === 1));
	assert.ok(chunks.every(chunk => Buffer.byteLength(chunk.code) <= 500_000));
});

test('renderer builds keep small and large display languages in separate JSON assets', async t => {
	const root = await mkdtemp(join(tmpdir(), 'ash-locale-assets-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const messages = ['English fixture', '翻译'.repeat(100_000)];
	const files = messages.map((_, i) => 'localizationCatalog.' + i + '.json');
	for (const [i, name] of files.entries()) await writeFile(join(root, name), JSON.stringify(messages[i]));
	await writeFile(join(root, 'index.js'), 'globalThis.urls = [' + files.map(name =>
		`new URL('./${name}?no-inline', import.meta.url)`).join(',') + ']');
	const result = await build({
		root, configFile: false, logLevel: 'silent', base: './',
		build: { write: false, rolldownOptions: { input: join(root, 'index.js'), output: rendererOutput } },
	});
	assert.ok(!Array.isArray(result) && 'output' in result);
	const json = result.output.filter(file => file.type === 'asset' && file.fileName.endsWith('.json'));
	assert.equal(json.length, 2);
	for (const file of result.output) {
		if (file.type === 'chunk') {
			assert.ok(file.code.length < 4096);
			assert.doesNotMatch(file.code, /English fixture|data:application\/json/);
		}
	}
});

test('keeps the V8 compile hint at the start of minified input chunks only', async () => {
	const input = 'fixture/src/ash/editor/common/cursor/cursor.ts';
	const other = 'fixture/src/ash/editor/common/cursor/other.ts';
	const result = await build({
		configFile: false,
		logLevel: 'silent',
		plugins: [{
			name: 'fixture',
			resolveId(id) { return id === input || id === other ? '\0/' + id : undefined; },
			load(id) { return `globalThis.fixture = ${JSON.stringify(id)};`; },
		}],
		build: { write: false, minify: true, rolldownOptions: { input: { input, other }, output: rendererOutput } },
	});
	assert.ok(!Array.isArray(result) && 'output' in result);
	const chunks = result.output.filter(output => output.type === 'chunk');
	const hinted = chunks.filter(chunk => chunk.code.startsWith('//# allFunctionsCalledOnLoad\n'));
	assert.deepEqual(hinted.map(chunk => chunk.name), ['input']);
	assert.ok(chunks.some(chunk => chunk.name === 'other'));
});
