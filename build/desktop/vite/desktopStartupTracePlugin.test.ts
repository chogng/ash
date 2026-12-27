import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import ts from 'typescript';
import { desktopStartupTracePlugin } from './desktopStartupTracePlugin.ts';

const desktopRoot = resolve(import.meta.dirname, '../../..');

test('Desktop trace checks emitted marks without rewriting startup source', () => {
	const plugin = desktopStartupTracePlugin();
	assert.equal(plugin.transform, undefined);
	const generateBundle = plugin.generateBundle as (_options: unknown, bundle: unknown) => void;
	const files = [
		'src/ash/code/electron-browser/workbench/workbench.ts',
		'src/ash/workbench/electron-browser/rendererApi.ts',
		'src/ash/platform/agentHost/electron-browser/localAgentHostService.ts',
		'src/ash/workbench/electron-browser/desktop.main.ts',
		'src/ash/workbench/browser/workbench.ts',
	];
	const bundle = Object.fromEntries(files.map(path => [path, { type: 'chunk', code: readFileSync(resolve(desktopRoot, path), 'utf8') }]));
	assert.doesNotThrow(() => generateBundle({}, bundle));
	assert.throws(() => generateBundle({}, { 'entry.js': { type: 'chunk', code: 'export const ready = true;' } }), /startup marks missing/u);
	assert.throws(() => generateBundle({}, { 'source.txt': { type: 'asset', source: Object.values(bundle).map(chunk => chunk.code).join('\n') } }), /startup marks missing/u);
});

test('Desktop trace marks each restored region and waits for asynchronous view creation', async () => {
	const file = resolve(desktopRoot, 'src/ash/workbench/browser/workbench.ts');
	const output = readFileSync(file, 'utf8');
	const start = output.indexOf('let isStartupRestoration = true;');
	const end = output.indexOf('const shellReady =', start);
	const restoration = ts.transpileModule(output.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2024 } }).outputText;
	const locations = { Sidebar: 0, Panel: 1, AuxiliaryBar: 2, Chat: 3 };
	const marks: string[] = [];
	const opened: { id: string; location: number; focus: boolean; reveal: boolean; }[] = [];
	let finish: () => void = () => assert.fail('view creation was not requested');
	const pending = new Promise<void>(resolvePromise => { finish = resolvePromise; });
	const context: { restoreActiveViewContainers?: () => Promise<void>; } = {};
	const install = new Function('paneParts', 'layout', 'panes', 'ViewContainerLocation', 'performance', 'deferredPaneLocations', restoration);
	install.call(context,
		new Map(Object.values(locations).map(location => [location, { getCompositeIdToRestore: () => `view-${location}` }])),
		{ isPartVisible: (part: string) => part !== 'part-3' },
		{
			getPartId: (location: number) => `part-${location}`,
			getActivePaneComposite: () => undefined,
			openPaneComposite(id: string, location: number, focus: boolean, { reveal }: { reveal: boolean; }) {
				opened.push({ id, location, focus, reveal });
				return pending;
			},
		},
		locations,
		{ mark: (name: string) => marks.push(name) },
		new Map(),
	);
	const restored = context.restoreActiveViewContainers!();
	assert.deepEqual({ opened, marks }, {
		opened: [0, 1, 2].map(location => ({ id: `view-${location}`, location, focus: false, reveal: false })),
		marks: ['ash.workbench.sidebar-restore-start', 'ash.workbench.panel-restore-start', 'ash.workbench.auxiliary-restore-start'],
	});
	finish();
	await restored;
	assert.equal(marks.at(-1), 'ash.workbench.views-restored');
	assert.equal(marks.filter(mark => mark === 'ash.workbench.views-restored').length, 1);
	const startupMarks = [...marks];
	await context.restoreActiveViewContainers!();
	assert.deepEqual(marks, startupMarks, 'workspace restoration must not repeat startup marks');
	// Hidden Chat is deferred at startup but restored without revealing it on workspace switches.
	assert.deepEqual(opened.slice(3), Object.values(locations).map(location => ({
		id: `view-${location}`, location, focus: false, reveal: false,
	})));
});

function workbenchClass(): ts.ClassDeclaration {
	const path = resolve(desktopRoot, 'src/ash/workbench/browser/workbench.ts');
	const source = readFileSync(path, 'utf8');
	const ast = ts.createSourceFile(path, source, ts.ScriptTarget.ES2024, true);
	const owner = ast.statements.find(statement => ts.isClassDeclaration(statement) && statement.name?.text === 'Workbench');
	assert.ok(owner && ts.isClassDeclaration(owner));
	return owner;
}

test('Workbench completion mark waits for services, editors, backups, and panes', async () => {
	const method = workbenchClass().members.find(member => ts.isMethodDeclaration(member) && member.name.getText() === 'completeStartupRestoration');
	assert.ok(method);
	const code = ts.transpileModule(`class Restoration { ${method.getText()} }`, { compilerOptions: { target: ts.ScriptTarget.ES2024 } }).outputText;
	const marks: string[] = [];
	const events: string[] = [];
	let finishServices!: () => void;
	let finishEditors!: () => void;
	let finishBackups!: () => void;
	let finishPanes!: () => void;
	const services = new Promise<void>(resolvePromise => { finishServices = resolvePromise; });
	const editors = new Promise<void>(resolvePromise => { finishEditors = resolvePromise; });
	const backups = new Promise<void>(resolvePromise => { finishBackups = resolvePromise; });
	const panes = new Promise<void>(resolvePromise => { finishPanes = resolvePromise; });
	const Restoration = new Function('performance', `${code}\nreturn Restoration;`)({ mark: (name: string) => marks.push(name) });
	const context = Object.assign(new Restoration(), {
		isDisposed: false,
		restoreEditorParts: () => { events.push('editors'); return editors; },
		restoreWorkingCopyBackups: () => { events.push('backups'); return backups; },
		logService: { trace: () => events.push('logged') },
	});
	const restored = context.completeStartupRestoration([services], panes, {}, {}, Promise.resolve(), { complete: () => events.push('editors-complete') }, () => events.push('fonts'), { beforeEditors: async () => { }, waitForOpen: async () => { } }, new Set());
	assert.deepEqual({ marks, events }, { marks: [], events: [] });
	finishServices();
	await setImmediate();
	assert.deepEqual({ marks, events }, { marks: [], events: ['editors'] });
	finishEditors();
	await setImmediate();
	assert.deepEqual({ marks, events }, { marks: [], events: ['editors', 'backups'] });
	finishBackups();
	await setImmediate();
	assert.deepEqual({ marks, events }, { marks: ['ash.workbench.editor-ready'], events: ['editors', 'backups', 'editors-complete'] });
	finishPanes();
	await restored;
	assert.deepEqual({ marks, events }, {
		marks: ['ash.workbench.editor-ready', 'ash.workbench.restored'],
		events: ['editors', 'backups', 'editors-complete', 'fonts', 'logged'],
	});
});

for (const first of ['restoration', 'timeout'] as const) {
	test(`Workbench advances to Restored when ${first} finishes first`, async () => {
		const constructor = workbenchClass().members.find(ts.isConstructorDeclaration);
		const setup = constructor?.body?.statements.find(statement => statement.getText().includes('LifecyclePhase.Restored'));
		assert.ok(setup);
		const code = ts.transpileModule(setup.getText(), { compilerOptions: { target: ts.ScriptTarget.ES2024 } }).outputText;
		const start = new Function('shellReady', 'lifecycleService', 'LifecyclePhase', 'timeout', 'RunOnceScheduler', 'onUnexpectedError', code);
		const restoration = Promise.withResolvers<void>();
		const limit = Promise.withResolvers<void>();
		const lifecycle = { phase: 2 };
		const errors: unknown[] = [];
		let cancelled = false;
		start.call(
			{ whenRestored: restoration.promise, _register: (value: unknown) => value },
			Promise.resolve(), lifecycle, { Restored: 3 },
			() => Object.assign(limit.promise, { cancel: () => { cancelled = true; } }),
			class { schedule() { } },
			(error: unknown) => errors.push(error),
		);
		await setImmediate();
		assert.equal(lifecycle.phase, 2);
		(first === 'restoration' ? restoration : limit).resolve();
		await setImmediate();
		assert.deepEqual(errors, []);
		assert.equal(lifecycle.phase, 3);
		assert.equal(cancelled, true);
	});
}
