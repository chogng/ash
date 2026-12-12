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
	const manifest = resolve(root, 'catalog.json');
	const spec = resolve(source, 'mcp/service.json');
	const server = resolve(source, 'server/run.mjs');
	await mkdir(resolve(source, 'mcp'), { recursive: true });
	await mkdir(resolve(source, 'server'), { recursive: true });
	await writeFile(server, '#!/usr/bin/env node\nthrow new Error("must never execute during packaging");\n', { mode: 0o755 });
	await writeFile(resolve(source, 'server/lib.mjs'), 'export const version = 1;');
	await writeFile(resolve(source, 'server/.DS_Store'), '');
	await writeFile(resolve(source, 'LICENSE'), 'Test terms');
	await writeFile(resolve(source, 'private.txt'), 'not bundled');
	const catalog = {
		schemaVersion: 2, packageType: 'plugin', id: 'marketplace/sample', version: '1.2.3', displayName: 'Sample', description: 'Read a local archive.', license: 'MIT',
		uiTargets: ['agents'], capabilities: [
			{ kind: 'mcp', id: 'chat-archive', path: 'mcp/service.json' },
			{ kind: 'mcp', id: 'other', path: 'mcp/other.json' },
		],
	};
	const definition = { schemaVersion: 1, transport: 'stdio', command: 'server/run.mjs', args: ['--reader'] };
	await writeFile(manifest, JSON.stringify(catalog));
	await writeFile(spec, JSON.stringify(definition));
	const stage = (path = output) => stageLocalMcpProject(manifest, source, 'chat-archive', path, 'book');
	return { root, source, output, stage, manifest, spec, server, catalog, definition };
}

test('stages one local MCP with its original arguments, an explicit grant and a launch target', async context => {
	const { output, stage } = await fixture(context);
	await stage();
	const read = async (path: string) => JSON.parse(await readFile(resolve(output, path), 'utf8'));
	const plugin = await read('extension/.ash-plugin/plugin.json');
	assert.equal(plugin.id, 'local/sample');
	assert.equal(plugin.description, 'Read a local archive.');
	assert.equal(plugin.metadata['ash/icon'], 'book');
	assert.deepEqual(plugin.permissions, [{ type: 'process', executable: 'server/run.mjs' }]);
	assert.deepEqual(plugin.contributions, { mcpServers: [{ id: 'chat-archive', definition: 'mcp/service.json' }] });
	assert.deepEqual(await read('extension/mcp/service.json'), { transport: { type: 'stdio', executable: 'server/run.mjs', args: ['--reader'] } });
	assert.deepEqual((await read('.vscode/launch.json')).configurations, [
		{ type: 'ashExtension', name: 'Launch Agent Window', request: 'launch', extensionPath: 'extension', target: 'agents' },
	]);
	assert.deepEqual((await readdir(resolve(output, 'extension'))).sort(), ['.ash-plugin', 'LICENSE', 'mcp', 'server']);
	assert.deepEqual((await readdir(resolve(output, 'extension/server'))).sort(), ['lib.mjs', 'run.mjs']);
	await assert.rejects(stage(), /existing project/);
});

test('stages the default localized description and rejects missing or invalid fallback text', async context => {
	const { catalog, manifest, output, stage } = await fixture(context);
	for (const description of [{ 'zh-CN': '读取记录' }, { en: [] }, { en: '' }]) {
		await writeFile(manifest, JSON.stringify({ ...catalog, description }));
		await assert.rejects(stage(), /Expected/);
	}
	await writeFile(manifest, JSON.stringify({ ...catalog, description: { en: 'Read history', 'zh-CN': '读取记录' } }));
	await stage();
	const staged = JSON.parse(await readFile(resolve(output, 'extension/.ash-plugin/plugin.json'), 'utf8'));
	assert.equal(staged.description, 'Read history');
});

test('rejects connector-dependent or ambiguous targets and paths outside the package', async context => {
	const { stage, catalog, manifest, source } = await fixture(context);
	await assert.rejects(stage(resolve(source, 'out')), /outside/);
	const [first] = catalog.capabilities;
	for (const capabilities of [[first, { kind: 'connector', id: 'test' }], [first, first], [{ ...first, path: 'mcp/../secret.json' }]]) {
		await writeFile(manifest, JSON.stringify({ ...catalog, capabilities }));
		await assert.rejects(stage(), /Expected/);
	}
});

test('does not stage remote, malformed or credential-bearing commands', async context => {
	const { stage, spec, definition } = await fixture(context);
	for (const change of [{ transport: 'http' }, { args: ['\0'] }, { command: 'server/../../run.mjs' }, { env: { NAME: 'value' } }]) {
		await writeFile(spec, JSON.stringify({ ...definition, ...change }));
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
	assert.deepEqual((await readdir(root)).sort(), ['catalog.json', 'src']);
});
