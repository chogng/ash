import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import ts from 'typescript';
import { checkLayers } from '../../checker/layersChecker.ts';
import layers from '../../checker/tsconfig.layers.json' with { type: 'json' };

const PROJECTS = layers.references.map(({ path }) => ({
	name: basename(path, '.json').slice('tsconfig.'.length),
	config: join('build/checker', path),
}));

const repositoryRoot = resolve(import.meta.dirname, '../../..');
const compiler = join(repositoryRoot, 'node_modules/bun', process.platform === 'win32' ? 'bun.exe' : 'bun');

function fixture(t: test.TestContext) {
	const directory = mkdtempSync(join(tmpdir(), 'ash-layer-checker-'));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	symlinkSync(join(repositoryRoot, 'node_modules'), join(directory, 'node_modules'), 'junction');
	const sourceRoot = join(directory, 'src/ash');
	const write = (name: string, content: string): void => {
		const path = join(sourceRoot, name);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content);
	};
	write('platform/ipc/common/mainProcessService.ts', 'export interface IMainProcessService { getChannel(name: string): unknown; }\nexport const IMainProcessService = {};\n');
	const config = join(directory, 'tsconfig.json');
	writeFileSync(config, JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', noLib: true, types: [] } }));
	return { directory, sourceRoot, write, check: () => checkLayers(config, sourceRoot) };
}

function officeFixture(t: test.TestContext) {
	const project = fixture(t);
	project.write('../../extensions/office/package.json', JSON.stringify({ name: 'office', publisher: 'ash', private: true, ashBuiltinFormats: true, ashUiTargets: ['ide', 'agents'] }));
	project.write('../../extensions/office/common/data.ts', 'export interface Page {}');
	project.write('../../extensions/office/common/api.ts', "export type { Page } from './data.js';");
	project.write('../../extensions/office/browser/reader/api.ts', 'export const read = () => ({});');
	return project;
}

test('Office workers and SDK re-exports cannot depend on editors, and consumers must use the public entry', t => {
	const project = officeFixture(t);
	project.write('editor/common/internal.ts', 'export interface Model {}');
	project.write('workbench/browser/view.ts', 'export const view = 1;');
	project.write('../../sdk/builtin-editor/worker.ts', "export type { Model } from '../../src/ash/editor/common/internal.js';");
	project.write('../../extensions/office/browser/workerMain.ts', "import type { Model } from '../../../sdk/builtin-editor/worker.js';");
	project.write('../../extensions/office/browser/word/api.ts', "export const read = () => import('../../../../src/ash/workbench/browser/view.js');");
	project.write('../../extensions/office/browser/sheets.ts', "new Worker(new URL('../../../src/ash/sessions/browser/editor.ts', import.meta.url));");
	project.write('../../extensions/office/browser/reader.ts', "import type { Page } from '../common/data.js';");
	project.write('sessions/browser/editor.ts', "import '../../../../extensions/office/browser/reader.js';");
	const violations = project.check();
	assert.deepEqual(violations.map(item => basename(item.fileName)).sort(), ['api.ts', 'editor.ts', 'sheets.ts', 'worker.ts']);
	assert.equal(violations.filter(item => item.message.includes('Built-in formats')).length, 3);
	assert.ok(violations.some(item => item.message.includes('browser/<format>/api')));
});

test('Office consumers use shared types in every environment and public format modules only in browsers', t => {
	const project = officeFixture(t);
	project.write('../../extensions/office/browser/writer/api.ts', 'export const write = () => {};');
	project.write('../../extensions/office/browser/reader/parser.ts', 'export const parse = () => ({});');
	const api = '../../../../extensions/office/common/api.js';
	const runtime = '../../../../extensions/office/browser/reader/api.js';
	project.write('sessions/common/types.ts', `import type { Page } from '${api}';`);
	project.write('sessions/browser/view.ts', `export type { Page } from '${api}'; import { read } from '${runtime}';`);
	project.write('sessions/browser/export.ts', "void import('../../../../extensions/office/browser/writer/api.js');");
	project.write('sessions/worker/task.ts', `export type Data = import('${api}').Page;`);
	assert.deepEqual(project.check(), []);

	project.write('sessions/common/internal.ts', "import type { Page } from '../../../../extensions/office/common/data.js';");
	project.write('../../extensions/office/browser/reader/detail/api.ts', 'export const internal = true;');
	project.write('sessions/browser/nested.ts', "import '../../../../extensions/office/browser/reader/detail/api.js';");
	project.write('sessions/browser/parser.ts', "void import('../../../../extensions/office/browser/reader/parser.js');");
	project.write('sessions/browser/direct.ts', "new Worker(new URL('../../../../extensions/office/browser/reader/api.ts', import.meta.url));");
	project.write('sessions/browser/value.ts', `import { Page } from '${api}';`);
	project.write('sessions/browser/lazy.ts', `void import('${api}');`);
	project.write('sessions/common/runtime.ts', `import { read } from '${runtime}';`);
	project.write('sessions/worker/import.ts', `export type Reader = typeof import('${runtime}').read;`);
	project.write('sessions/browser/mixed.ts', `import { read, type Page } from '${runtime}';`);
	project.write('sessions/browser/type.ts', `import type { read } from '${runtime}';`);
	project.write('sessions/worker/worker.ts', `void import('${runtime}');`);
	project.write('../../sdk/builtin-editor/sdkRuntime.ts', "export { read } from '../../extensions/office/browser/reader/api.js';");
	project.write('../../sdk/builtin-editor/forward.ts', "export type { Page } from '../../extensions/office/common/api.js';");
	assert.deepEqual(project.check().map(item => basename(item.fileName)).sort(),
		['direct.ts', 'forward.ts', 'import.ts', 'internal.ts', 'lazy.ts', 'mixed.ts', 'nested.ts', 'parser.ts', 'runtime.ts', 'sdkRuntime.ts', 'type.ts', 'value.ts', 'worker.ts']);
});

test('each public Office module exports values only, including entries with no consumers', t => {
	const project = officeFixture(t);
	project.write('../../extensions/office/browser/reader/api.ts', "export class Reader {}\nexport type { Page } from '../../common/api.js';");
	project.write('../../extensions/office/browser/writer/api.ts', "export type { Reader } from '../reader/api.js';");
	project.write('sessions/browser/view.ts', "import { Reader } from '../../../../extensions/office/browser/reader/api.js';");
	const violations = project.check();
	assert.deepEqual(violations.map(item => [basename(dirname(item.fileName)), item.line]), [['reader', 2], ['writer', 1]]);
});

test('Office common contracts reject executable code, parser types and editor dependencies', t => {
	const project = officeFixture(t);
	project.write('sessions/common/model.ts', 'export interface Model {}');
	project.write('../../extensions/office/browser/reader/parser.ts', 'export interface Parsed {}');
	project.write('../../extensions/office/common/api.ts', "export type { Parsed } from '../browser/reader/parser.js';");
	project.write('../../extensions/office/common/data.ts', "export type { Model } from '../../../src/ash/sessions/common/model.js';");
	project.write('../../extensions/office/common/value.ts', 'export const value = 1;');
	assert.deepEqual(project.check().map(item => basename(item.fileName)).sort(), ['api.ts', 'data.ts', 'value.ts']);
});

test('runtime imports reject Node/Electron through every literal import form', t => {
	const project = fixture(t);
	const cases = [
		['common/import.ts', "import 'node:fs';"],
		['common/reexport.ts', "export * from 'fs/promises';"],
		['browser/dynamic.ts', "void import('node:os');"],
		['browser/type.ts', "export type Host = typeof import('electron');"],
		['worker/require.ts', "declare const require: (name: string) => unknown; require('node:path');"],
		['electron-browser/import.ts', "import 'node:crypto';"],
		['browser/equal.ts', "import host = require('electron/renderer'); void host;"],
	] as const;
	for (const [name, content] of cases) project.write(`base/${name}`, content);
	const violations = project.check();
	assert.deepEqual(violations.map(item => relative(project.sourceRoot, item.fileName).replaceAll('\\', '/')).sort(), cases.map(([name]) => `base/${name}`).sort());
	assert.ok(violations.every(item => item.line === 1 && item.character > 0 && item.message.includes('unavailable')));
});

test('native IPC type checks follow import aliases, namespaces and re-exports', t => {
	const project = fixture(t);
	project.write('platform/ipc/electron-browser/public.ts', "export { IMainProcessService as DesktopIPC } from '../common/mainProcessService.js';");
	project.write('workbench/browser/alias.ts', "import type { DesktopIPC as Host } from '../../platform/ipc/electron-browser/public.js'; export type Leak = Host;");
	project.write('workbench/common/namespace.ts', "import type * as IPC from '../../platform/ipc/common/mainProcessService.js'; export type Leak = IPC.IMainProcessService;");
	const violations = project.check();
	assert.deepEqual([...new Set(violations.map(item => relative(project.sourceRoot, item.fileName).replaceAll('\\', '/')))].sort(), ['workbench/browser/alias.ts', 'workbench/common/namespace.ts']);
	assert.ok(violations.every(item => item.message.includes('IMainProcessService')));
});

test('native IPC checks identify inferred receivers without a native type name in the consumer', t => {
	const project = fixture(t);
	project.write('platform/ipc/electron-browser/factory.ts', "import type { IMainProcessService } from '../common/mainProcessService.js'; export declare function getHost(): IMainProcessService;");
	project.write('workbench/browser/inferred.ts', "import { getHost } from '../../platform/ipc/electron-browser/factory.js'; getHost().getChannel('logger');");
	const violations = project.check();
	assert.equal(violations.length, 1);
	assert.equal(relative(project.sourceRoot, violations[0]!.fileName).replaceAll('\\', '/'), 'workbench/browser/inferred.ts');
	assert.match(violations[0]!.message, /Inferred IMainProcessService/);
});

test('native IPC names retain default, namespace and qualified aliases across re-exports', t => {
	const project = fixture(t);
	project.write('platform/ipc/electron-browser/public.ts', "export { IMainProcessService as DesktopIPC, IMainProcessService as default } from '../common/mainProcessService.js';");
	project.write('workbench/browser/default.ts', "import Host from '../../platform/ipc/electron-browser/public.js'; export type Leak = Host;");
	project.write('workbench/browser/namespace.ts', "import * as IPC from '../../platform/ipc/electron-browser/public.js'; export type Leak = IPC.DesktopIPC;");
	project.write('workbench/browser/qualified.ts', "import IPC = require('../../platform/ipc/electron-browser/public.js'); import Host = IPC.DesktopIPC; export type Leak = Host;");
	project.write('workbench/browser/escaped.ts', String.raw`import type { DesktopIPC as \u0048ost } from '../../platform/ipc/electron-browser/public.js'; export type Leak = Host;`);
	project.write('workbench/browser/local.ts', 'interface Host { value: number; } export const local: Host = { value: 1 };');
	const violations = project.check();
	assert.deepEqual([...new Set(violations.map(item => relative(project.sourceRoot, item.fileName).replaceAll('\\', '/')))].sort(), [
		'workbench/browser/default.ts', 'workbench/browser/escaped.ts', 'workbench/browser/namespace.ts', 'workbench/browser/qualified.ts',
	]);
	assert.ok(violations.every(item => item.message.includes('IMainProcessService')));
});

test('inferred service handles retain inherited, union, intersection and generic container checks', t => {
	const project = fixture(t);
	project.write('platform/ipc/common/remoteService.ts', 'export interface RemoteService { getChannel(name: string): unknown; }');
	project.write('platform/ipc/common/mainProcessService.ts', "import type { RemoteService } from './remoteService.js'; export interface IMainProcessService extends RemoteService {} export const IMainProcessService = {};");
	project.write('platform/ipc/electron-browser/factory.ts', `
import type { IMainProcessService } from '../common/mainProcessService.js';
interface Derived extends IMainProcessService { value: number; }
interface Box<T> { value: T; touch(): void; }
type Tuple<T> = [T];
export declare function inherited(): Derived;
export declare function intersection(): IMainProcessService & { value: number };
export declare function union(): IMainProcessService | { getChannel(name: string): unknown };
export declare function generic(): Box<IMainProcessService>;
export declare function tupleUnion(): IMainProcessService | [string];
export declare function instantiatedTuple(): Tuple<IMainProcessService> | number;
`);
	const cases = [
		['inherited', "inherited()['getChannel']('logger');"],
		['intersection', "intersection().getChannel('logger');"],
		['union', "union()?.getChannel('logger');"],
		['generic', 'generic().touch();'],
		['tupleUnion', 'tupleUnion().toString();'],
		['instantiatedTuple', 'instantiatedTuple().toString();'],
	] as const;
	for (const [name, expression] of cases) project.write(`workbench/browser/${name}.ts`, `import { ${name} } from '../../platform/ipc/electron-browser/factory.js'; ${expression}`);
	const violations = project.check();
	assert.deepEqual(violations.map(item => relative(project.sourceRoot, item.fileName).replaceAll('\\', '/')).sort(), cases.map(([name]) => `workbench/browser/${name}.ts`).sort());
	assert.ok(violations.every(item => item.message.includes('Inferred IMainProcessService')));
});

test('ambient global service handles are checked even when consumers have no imports', t => {
	const project = fixture(t);
	project.write('platform/ipc/electron-browser/globals.ts', "import type { IMainProcessService } from '../common/mainProcessService.js'; declare global { function nativeHost(): IMainProcessService; }");
	project.write('workbench/browser/global.ts', "nativeHost().getChannel('logger');");
	const violations = project.check();
	assert.equal(violations.length, 1);
	assert.equal(relative(project.sourceRoot, violations[0]!.fileName).replaceAll('\\', '/'), 'workbench/browser/global.ts');
	assert.match(violations[0]!.message, /Inferred IMainProcessService/);
});

test('module augmentations and UMD namespaces retain implicit service dependencies', t => {
	const project = fixture(t);
	project.write('platform/ipc/electron-browser/public.ts', 'export {};');
	project.write('platform/ipc/electron-browser/augment.ts', `
import './public.js';
declare module './public.js' { export function getHost(): import('../common/mainProcessService.js').IMainProcessService; }
`);
	project.write('platform/ipc/electron-browser/umd.d.ts', "import type { IMainProcessService } from '../common/mainProcessService.js'; export as namespace nativeAPI; export declare function getHost(): IMainProcessService;");
	project.write('workbench/browser/augmented.ts', "import { getHost } from '../../platform/ipc/electron-browser/public.js'; getHost().getChannel('logger');");
	project.write('workbench/browser/umd.ts', "nativeAPI.getHost().getChannel('logger');");
	const violations = project.check();
	assert.deepEqual(violations.map(item => relative(project.sourceRoot, item.fileName).replaceAll('\\', '/')).sort(), ['workbench/browser/augmented.ts', 'workbench/browser/umd.ts']);
	assert.ok(violations.every(item => item.message.includes('Inferred IMainProcessService')));
});

test('dynamic imports retain inferred service dependencies', t => {
	const project = fixture(t);
	writeFileSync(join(project.directory, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', lib: ['ES2022'], types: [] } }));
	project.write('platform/ipc/electron-browser/factory.ts', "import type { IMainProcessService } from '../common/mainProcessService.js'; export declare function getHost(): IMainProcessService;");
	project.write('workbench/browser/dynamic.ts', "async function use() { const factory = await import('../../platform/ipc/electron-browser/factory.js'); factory.getHost().getChannel('logger'); }");
	const violations = project.check();
	assert.equal(violations.length, 1);
	assert.match(violations[0]!.message, /Inferred IMainProcessService/);
});

test('unrelated same-name types, host adapters and excluded test fixtures remain valid', t => {
	const project = fixture(t);
	project.write('workbench/browser/local.ts', 'interface IMainProcessService { getChannel(): void; } declare const local: IMainProcessService; local.getChannel(); export {};');
	project.write('platform/ipc/electron-browser/client.ts', "import type { IMainProcessService } from '../common/mainProcessService.js'; export const use = (host: IMainProcessService) => host.getChannel('logger');");
	project.write('base/node/client.ts', "import 'node:fs';");
	project.write('base/test/browser/invalid.ts', "import 'node:fs';");
	project.write('base/browser/fixtures/invalid.ts', "import 'electron';");
	assert.deepEqual(project.check(), []);
});

test('sandbox preload exceptions permit Electron but do not permit Node modules', t => {
	const project = fixture(t);
	const path = 'platform/browserView/electron-browser/preload-browserView.ts';
	project.write(path, "declare const require: (name: string) => unknown; require('electron');");
	assert.deepEqual(project.check(), []);
	project.write(path, "declare const require: (name: string) => unknown; require('node:fs');");
	assert.equal((project.check()).length, 1);
	assert.match((project.check())[0]!.message, /node:fs/);
});

test('configuration and missing-contract errors fail instead of silently checking nothing', t => {
	const project = fixture(t);
	assert.throws(() => checkLayers(join(project.directory, 'missing.json'), project.sourceRoot), /read|Cannot/i);
	project.write('platform/ipc/common/mainProcessService.ts', 'export {};');
	assert.throws(() => project.check(), /Missing IMainProcessService contract/);
	const result = spawnSync(compiler, [join(repositoryRoot, 'build/checker/layersChecker.ts'), '--unknown'], { cwd: repositoryRoot, encoding: 'utf8' });
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Usage:/);
});

test('environment projects cover each runtime and keep privileged preloads out of the renderer', () => {
	assert.deepEqual(PROJECTS.map(project => project.name), ['browser', 'worker', 'node', 'electron-browser', 'electron-main', 'electron-utility', 'preload']);
	for (const project of PROJECTS) {
		const parsed = ts.getParsedCommandLineOfConfigFile(join(repositoryRoot, project.config), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: diagnostic => assert.fail(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')) });
		assert.ok(parsed && parsed.fileNames.length > 0, project.name);
		assert.deepEqual(parsed.errors, [], project.name);
		assert.deepEqual(parsed.fileNames.filter(path => /\/(?:test|fixtures)\//u.test(path)), [], project.name);
		if (project.name === 'electron-browser') {
			assert.ok(!parsed.fileNames.some(path => path.endsWith('preload-browserView.ts') || path.endsWith('preload.cts')));
			assert.deepEqual(parsed.options.types, ['vite/client', '@webgpu/types']);
		}
	}
});

test('the real environment configurations reject unavailable globals and accept their own APIs', t => {
	const project = fixture(t);
	const cases = [
		{ name: 'common', config: 'tsconfig.common.json', valid: 'export const value = 1;', invalid: 'export const value = document.body;' },
		{ name: 'browser', valid: 'export const value = document.body;', invalid: 'export const value = process.pid;' },
		{ name: 'worker', valid: "self.postMessage('ready');", invalid: 'export const value = document.body;' },
		{ name: 'node', valid: 'export const value = process.pid;', invalid: 'export const value = document.body;' },
		{ name: 'electron-browser', valid: 'export const value = document.body;', invalid: 'export const value = process.pid;' },
		{ name: 'electron-main', valid: "import { app } from 'electron/main'; export const value = app.getPath('temp');", invalid: 'export const value = document.body;' },
		{ name: 'electron-utility', valid: 'export const value = process.pid;', invalid: 'export const value = document.body;' },
		{ name: 'preload', valid: "const { ipcRenderer } = require('electron') as typeof import('electron'); void ipcRenderer;", invalid: 'const value: string = 123; void value;' },
	];
	for (const item of cases) {
		const source = join(project.directory, `${item.name}.ts`);
		const config = join(project.directory, `${item.name}.json`);
		const base = 'config' in item ? item.config! : PROJECTS.find(project => project.name === item.name)!.config;
		writeFileSync(config, JSON.stringify({ extends: join(repositoryRoot, base), compilerOptions: { rootDir: project.directory, noEmit: true, incremental: false }, files: [source], include: [], exclude: [] }));
		for (const [content, status] of [[item.valid, 0], [item.invalid, 1]] as const) {
			writeFileSync(source, content);
			const result = spawnSync(compiler, ['check', '-p', config, '--all'], { cwd: repositoryRoot, encoding: 'utf8', timeout: 30_000 });
			assert.equal(result.error, undefined, item.name);
			assert.equal(result.status, status, `${item.name}: ${result.stdout}\n${result.stderr}`);
		}
	}
});

test('incremental layer checks invalidate imported types and recover after an edit', t => {
	const { directory } = fixture(t);
	writeFileSync(join(directory, 'tsconfig.json'), JSON.stringify({ files: [], references: [{ path: './browser.json' }] }));
	writeFileSync(join(directory, 'browser.json'), JSON.stringify({ files: ['consumer.ts'], compilerOptions: { types: [], noEmit: true } }));
	writeFileSync(join(directory, 'consumer.ts'), "import { value } from './shared'; export const count: number = value;");
	for (const [value, status] of [['1', 0], ["'invalid'", 1], ['2', 0]] as const) {
		writeFileSync(join(directory, 'shared.ts'), `export const value = ${value};`);
		const result = spawnSync(compiler, ['check', '-b', '-i', '-p', 'tsconfig.json', '--all'], { cwd: directory, encoding: 'utf8', timeout: 30_000 });
		const output = result.stdout + result.stderr;
		assert.equal(result.status, status, output);
		if (status) assert.match(output, /TS2322/);
	}
});

test('ambient Node declarations cannot grant host globals to Web code or ban same-named locals', t => {
	const project = fixture(t);
	project.write('base/common/dependency.d.ts', '/// <reference types="node" />\n');
	project.write('workbench/browser/process.ts', 'export const unavailable = globalThis.process;');
	project.write('workbench/worker/type.ts', 'export type Unavailable = NodeJS.Timeout;');
	project.write('workbench/electron-browser/buffer.ts', 'export const unavailable = Buffer.alloc(1);');
	project.write('workbench/browser/local.ts', 'const process = { pid: 1 }; const Buffer = { value: 1 }; export const valid = process.pid + Buffer.value;');
	const violations = project.check();
	assert.deepEqual(violations.map(item => relative(project.sourceRoot, item.fileName).replaceAll('\\', '/')).sort(), ['workbench/browser/process.ts', 'workbench/electron-browser/buffer.ts', 'workbench/worker/type.ts']);
	assert.ok(violations.every(item => item.message.includes('Host global')));
});

test('Web code cannot obtain host capabilities by importing an internal Node adapter', t => {
	const project = fixture(t);
	project.write('base/node/host.ts', 'export const host = {};');
	project.write('base/browser/host.ts', "export { host } from '../node/host.js';");
	const violations = project.check();
	assert.equal(violations.length, 1);
	assert.match(violations[0]!.message, /Host module/);
});

test('configured module aliases cannot hide internal Node adapters', t => {
	const project = fixture(t);
	project.write('base/node/host.ts', 'export const host = {};');
	project.write('base/browser/host.ts', "export { host } from '@host';");
	writeFileSync(join(project.directory, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, module: 'NodeNext', moduleResolution: 'NodeNext', noLib: true, types: [], paths: { '@host': ['./src/ash/base/node/host.ts'] } } }));
	const violations = project.check();
	assert.equal(violations.length, 1);
	assert.match(violations[0]!.message, /Host module '@host'/);
});
