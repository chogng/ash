import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { stageLocalMcpProject } from './localMcpPackage.ts';

async function fixture(context: TestContext) {
	const root = await mkdtemp(resolve(tmpdir(), 'ash-mcp-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	const source = resolve(root, 'src');
	const output = resolve(root, 'project');
	const manifest = resolve(source, 'plugin.json');
	const spec = resolve(source, 'mcp.json');
	const server = resolve(source, 'server/run.mjs');
	await mkdir(resolve(source, 'server'), { recursive: true });
	await writeFile(server, '#!/usr/bin/env node\nthrow new Error("must never execute during packaging");\n', { mode: 0o755 });
	await writeFile(resolve(source, 'server/lib.mjs'), 'export const version = 1;');
	await writeFile(resolve(source, 'server/.DS_Store'), '');
	await writeFile(resolve(source, 'LICENSE'), 'Test terms');
	await writeFile(resolve(source, 'private.txt'), 'not bundled');
	const catalog = {
		$schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
		name: 'sample', version: '1.2.3', description: 'Read a local archive.', license: 'MIT',
		extensions: { 'io.github.chogng.extensions': { publisher: 'example', packageType: 'plugin', displayName: 'Sample', uiTargets: ['agents'] } },
	};
	const definition = { type: 'stdio', command: './server/run.mjs', args: ['--reader'] };
	await writeFile(manifest, JSON.stringify(catalog));
	const writeServer = (server: object) => writeFile(spec, JSON.stringify({
		$schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
		mcpServers: { 'chat-archive': server, other: { type: 'stdio', command: './server/other' } },
	}));
	await writeServer(definition);
	const stage = (path = output) => stageLocalMcpProject(source, 'chat-archive', path, 'book');
	return { root, source, output, stage, manifest, spec, server, catalog, definition, writeServer };
}

test('stages one local MCP with its original arguments, an explicit grant and a launch target', async context => {
	const { output, stage } = await fixture(context);
	await stage();
	const read = async (path: string) => JSON.parse(await readFile(resolve(output, path), 'utf8'));
	const manifest = await read('extension/plugin.json');
	const plugin = manifest.extensions['io.github.chogng.ash'];
	assert.equal(manifest.license, 'MIT');
	assert.equal(plugin.id, 'local/sample');
	assert.equal(manifest.description, 'Read a local archive.');
	assert.equal(plugin.metadata['ash/icon'], 'book');
	assert.deepEqual(plugin.permissions, [{ type: 'process', executable: 'server/run.mjs' }]);
	assert.ok(!('contributions' in plugin));
	assert.deepEqual(await read('extension/mcp.json'), {
		$schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
		mcpServers: { 'chat-archive': { type: 'stdio', command: './server/run.mjs', args: ['--reader'] } },
	});
	assert.deepEqual((await read('.vscode/launch.json')).configurations, [
		{ type: 'ashExtension', name: 'Launch Agent Window', request: 'launch', extensionPath: 'extension', target: 'agents' },
	]);
	assert.deepEqual((await readdir(resolve(output, 'extension'))).sort(), ['LICENSE', 'mcp.json', 'plugin.json', 'server']);
	assert.deepEqual((await readdir(resolve(output, 'extension/server'))).sort(), ['lib.mjs', 'run.mjs']);
	await assert.rejects(stage(), /existing project/);
});

test('stages current Ash plugins with a LICENSE file and a separate local identity', async context => {
	const { catalog, manifest, output, stage } = await fixture(context);
	await writeFile(manifest, JSON.stringify({ ...catalog, author: { name: 'Ash' }, license: undefined }));
	await stage();
	const plugin = JSON.parse(await readFile(resolve(output, 'extension/plugin.json'), 'utf8'));
	assert.equal(plugin.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
	assert.equal(plugin.name, 'sample');
	assert.equal(plugin.extensions['io.github.chogng.ash'].id, 'local/sample');
	assert.ok(!('license' in plugin));
	assert.equal(await readFile(resolve(output, 'extension/LICENSE'), 'utf8'), 'Test terms');
});

test('rejects malformed plugin names and invalid optional license values', async context => {
	const { catalog, manifest, stage } = await fixture(context);
	for (const change of [{ name: 'bad--name' }, { name: 'sub/name' }, { name: '' + 'a'.repeat(65) }, { license: '' }, { license: null }]) {
		await writeFile(manifest, JSON.stringify({ ...catalog, ...change }));
		await assert.rejects(stage(), /Expected/);
	}
});

test('stages the English description and rejects localized maps in the root field', async context => {
	const { catalog, manifest, output, stage } = await fixture(context);
	for (const description of [{ 'zh-CN': '读取记录' }, { en: [] }, { en: '' }]) {
		await writeFile(manifest, JSON.stringify({ ...catalog, description }));
		await assert.rejects(stage(), /Expected/);
	}
	await writeFile(manifest, JSON.stringify({ ...catalog, description: 'Read history' }));
	await stage();
	const staged = JSON.parse(await readFile(resolve(output, 'extension/plugin.json'), 'utf8'));
	assert.equal(staged.description, 'Read history');
});

test('rejects connector-dependent or ambiguous targets and paths outside the package', async context => {
	const { stage, catalog, manifest, source } = await fixture(context);
	await assert.rejects(stage(resolve(source, 'out')), /outside/);
	const listing = catalog.extensions['io.github.chogng.extensions'];
	for (const extra of [{ capabilities: [{ kind: 'connector', id: 'test' }] }, { mcpRuntimes: { 'chat-archive': {} } }, { packageType: 'editor' }]) {
		await writeFile(manifest, JSON.stringify({ ...catalog, extensions: { 'io.github.chogng.extensions': { ...listing, ...extra } } }));
		await assert.rejects(stage(), /Expected/);
	}
});

test('does not stage remote, malformed, managed or credential-bearing commands', async context => {
	const { stage, writeServer, definition } = await fixture(context);
	for (const change of [{ type: 'streamable-http' }, { args: ['\0'] }, { command: 'server/../../run.mjs' }, { env: { NAME: 'value' } }, { runtime: { type: 'node', version: '>=22', dependencies: [] } }]) {
		await writeServer({ ...definition, ...change });
		await assert.rejects(stage(), /packaged stdio/);
	}
});

test('rejects links and non-executables without leaving a partial project', { skip: process.platform === 'win32' }, async context => {
	const { root, output, stage, server, source } = await fixture(context);
	await chmod(server, 0o644);
	await assert.rejects(stage(), /executable/);
	await chmod(server, 0o755);
	await symlink(server, resolve(source, 'server/linked'));
	await assert.rejects(stage(), /regular server files/);
	await assert.rejects(lstat(output), { code: 'ENOENT' });
	assert.deepEqual((await readdir(root)).sort(), ['src']);
});
