import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, cp, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import test from 'node:test';

const repository = resolve(import.meta.dirname, '../..');

test('a TypeScript author installs the packed Ash SDK and builds outside the checkout without Rust', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ash-typescript-author-'));
	try {
		const project = join(directory, 'extension');
		const artifacts = join(directory, 'packages');
		await mkdir(project); await mkdir(artifacts);
		// pnpm's pinned Node runtime need not contain npm. Resolve the host npm CLI
		// from PATH, avoiding npm.cmd's shell requirement on Windows.
		let npm: string | undefined;
		// pnpm can hardlink Node into node_modules/.bin, which has no adjacent npm.
		const node = await realpath(process.env.npm_node_execpath ?? process.execPath);
		for (const bin of [dirname(node), dirname(process.execPath), ...(process.env.PATH ?? '').split(delimiter).filter(Boolean)]) {
			try {
				npm = await realpath(resolve(bin, process.platform === 'win32' ? 'node_modules/npm/bin/npm-cli.js' : 'npm'));
				break;
			} catch (error) {
				if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
			}
		}
		assert.ok(npm, 'The independent author installation test requires npm on PATH');
		const runNpm = (args: string[], cwd: string) => execFileSync(process.execPath, [npm, ...args, '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--cache', join(directory, 'cache')], { cwd, encoding: 'utf8', timeout: 30_000 });
		const packed = JSON.parse(runNpm(['pack', join(repository, 'sdk/typescript'), '--json', '--pack-destination', artifacts], directory)) as { filename: string; files: { path: string; }[]; }[];
		assert.equal(packed.length, 1);
		const archive = join(artifacts, packed[0].filename);
		await writeFile(join(project, 'package.json'), JSON.stringify({ name: 'independent-ash-extension', version: '1.0.0', private: true, type: 'module' }));
		runNpm(['install', archive, '--package-lock=false'], project);
		const installed = join(project, 'node_modules/@ash/sdk');
		assert.equal(await realpath(installed), join(await realpath(project), 'node_modules/@ash/sdk'), 'the author receives a package copy, not a link into the Ash checkout');
		const manifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
		assert.equal(manifest.name, '@ash/sdk');
		assert.deepEqual(Object.keys(manifest.dependencies ?? {}), [], 'the author does not install Ash internals');
		assert(!packed[0].files.some(file => /(?:^|\/)(?:Cargo\.(?:toml|lock)|crates|resources\/extension-host)(?:\/|$)/u.test(file.path)), 'Rust and host implementations stay in the Ash product');
		await writeFile(join(project, 'extension.ts'), `import * as ash from '@ash/sdk';
const gallery = { command: 'browse', title: 'Browse' };
const scenes = [{ id: 'reef', label: 'Reef', coverage: 'content', still: 'reef.png' }] as const;
const art: ash.ModArtwork = {
  palette: ['#000000', '#000011', '#000022', '#ffffff'], effect: 'ocean', particles: 'stars', speed: 'slow'
};
// @ts-expect-error A palette has four entries.
const shortPalette: ash.ModArtwork = { ...art, palette: ['#000000'] };
// @ts-expect-error A scene uses either inline art or PNG resources.
const mixedScene: ash.ModScene = { ...scenes[0], art };
// @ts-expect-error A sprite strip has at most eight frames.
const tooManyFrames: ash.ModScene = { ...scenes[0], sprites: [{ layer: 'a.png', frames: 9, periodMs: 10000, x: 1, y: 2, width: 3, travel: 4 }] };
const mods: ash.ModContribution[] = [
  { id: 'themes', apiVersion: 1, scenes, gallery },
  { id: 'counter', apiVersion: 1, commands: ['count'] },
  { id: 'custom', apiVersion: 1, commands: ['show'], scenes },
  // @ts-expect-error A gallery needs scenes.
  { id: 'empty', apiVersion: 1, gallery },
  // @ts-expect-error A gallery and custom commands are mutually exclusive.
  { id: 'mixed', apiVersion: 1, commands: ['show'], scenes, gallery },
  // @ts-expect-error An interactive Mod must declare a command.
  { id: 'empty', apiVersion: 1, commands: [] },
  // @ts-expect-error A scene pack must contain a scene.
  { id: 'empty', apiVersion: 1, scenes: [] },
];
// @ts-expect-error A named option consumes exactly one value.
const option: ash.ModCommandParameter = { name: 'step', kind: 'option', rest: true };
// @ts-expect-error Only dynamic choice providers may return an empty list.
const noChoices: ash.ModCommandParameter = { name: 'step', choices: [] };
// @ts-expect-error Binding handlers must be synchronous.
ash.mods.register('async', async on => on('activate', () => {}));
// @ts-expect-error Importing the SDK must not add browser globals to a Node project.
type BrowserCanvas = OffscreenCanvas;
export function activate(context: ash.ExtensionContext): void {
  context.subscriptions.push(ash.mods.register('counter', on => {
    on('activate', ($, event) => {
      const type: 'activate' = event.type;
      $.command.register({ name: 'count', description: 'Count', parameters: [
        { name: 'start', choices: ['1', '2'] },
        { name: 'step', kind: 'option', choices: { async search(query, params, token) {
          return token.isCancellationRequested ? [] : [params.start ?? query];
        } } },
        { name: 'label', rest: true, choices: params => params.step ? [params.step] : [] },
      ] });
      // @ts-expect-error Omit parameters for raw arguments.
      $.command.register({ name: 'empty', description: 'Empty', parameters: [] });
      // @ts-expect-error No UI effects during activation.
      $.ui.close({ id: 'count' });
    });
    on('command.run', { command: 'count' }, ($, event) => {
      const type: 'command.run' = event.type;
      // @ts-expect-error The host freezes the event.
      event.args = 'changed';
      // @ts-expect-error Optional values can be absent even for a parameterized command.
      if (event.params) event.params.start.toUpperCase();
      // @ts-expect-error Commands can only be registered during activation.
      $.command.register({ name: 'late', description: 'Late' });
      const view = { kind: 'band', id: 'count', title: 'Count', text: event.args } as const;
      const actions = [{ id: 'add', label: 'Add' }];
      if (event.args) $.ui.place({ ...view, slot: 'underlay' });
      else $.ui.place({ ...view, slot: 'abovePrompt', actions });
      // @ts-expect-error The underlay cannot contain buttons.
      const invalid: ash.ModView = { ...view, slot: 'underlay', actions };
      // @ts-expect-error A scene picker cannot inherit band text through a spread.
      const mixed: ash.ModView = { ...view, kind: 'scenes', source: 'all' };
    });
    on('ui.action', { id: 'count' }, ($, event) => {
      const type: 'ui.action' = event.type;
      if (event.action === 'close') $.ui.close({ id: event.id });
    });
    on('ui.dismiss', { id: 'count' }, ($, event) => {
      const type: 'ui.dismiss' = event.type;
      const slots: readonly ash.ModSlot[] = $.ui.slots;
      // @ts-expect-error Dismissal allows cleanup only.
      $.ui.place({ kind: 'scenes', id: event.id, title: 'Themes', source: 'all' });
    });
  }));
  context.subscriptions.push(ash.env.onDidChangeLanguage(language => {
    const current: string = language;
    if (current !== ash.env.language) throw new Error('Unexpected display language');
  }));
  context.subscriptions.push(ash.commands.register('example.state', async () => {
    await context.storage.update('count', 1);
    await context.storage.update('deleted', undefined);
    const value: ash.JsonValue | undefined = await context.storage.get('count');
    await context.secrets.store('account-token', 'synthetic');
    const secret: string | undefined = await context.secrets.get('account-token');
    const deleted: boolean = await context.secrets.delete('account-token');
    // @ts-expect-error No public state snapshot or revision protocol.
    await context.storage.read();
    // @ts-expect-error No public state change polling.
    await context.storage.waitForChange(0);
    // @ts-expect-error No public secret cursor/reset protocol.
    await context.secrets.waitForChange();
    // @ts-expect-error Secrets have no caller-selected namespace.
    await context.secrets.get('token', 'another-extension');
    // @ts-expect-error Only JSON values can be persisted.
    await context.storage.update('callback', () => true);
    // @ts-expect-error TS secrets accept strings.
    await context.secrets.store('token', {value: true});
    return value;

  }));
  context.subscriptions.push(ash.commands.register('example.configure', async () => {
    const configuration = ash.workspace.getConfiguration('example');
    await configuration.update('enabled', true, 'workspace');
    await configuration.update('enabled', undefined, 'user');
    // @ts-expect-error A configuration write requires an explicit target.
    await configuration.update('enabled', true);
    // @ts-expect-error Folder writes are not supported by this contract.
    await configuration.update('enabled', true, 'folder');
    // @ts-expect-error Functions cannot cross the configuration JSON boundary.
    await configuration.update('enabled', () => true, 'user');
  }));
  context.subscriptions.push(ash.commands.register('example.read', async (path: string) => {
    const text: string = await ash.files.readTextFile(path);
    return text.toUpperCase();
  }));
  context.subscriptions.push(
    ash.languages.registerHoverProvider('typescript', { provideHover(document, position, token) {
      return token.isCancellationRequested ? undefined : new ash.Hover(document.getText(), new ash.Range(position, position));
    } }),
    ash.languages.registerCompletionItemProvider('typescript', { provideCompletionItems() {
      return new ash.CompletionList([new ash.CompletionItem('Ash completion', ash.CompletionItemKind.Text)]);
    } }),
    ash.tasks.registerTaskProvider('example', { provideTasks() {
      return [new ash.Task({type: 'example'}, ash.TaskScope.Workspace, 'Build', 'example', new ash.ProcessExecution('node', ['build.mjs']))];
    } }),
    ash.debug.registerDebugConfigurationProvider('example', { resolveDebugConfiguration(_folder, configuration) { return configuration; } }),
    ash.debug.registerDebugAdapterDescriptorFactory('example', { createDebugAdapterDescriptor() { return new ash.DebugAdapterExecutable('node', ['adapter.mjs']); } }),
    ash.speech.registerSpeechProvider('example', {
      provideSpeechToTextSession() { return {onDidChange: new ash.EventEmitter<{status: ash.SpeechToTextStatus; text?: string}>().event}; },
      provideTextToSpeechSession() { return {onDidChange: new ash.EventEmitter<{status: ash.TextToSpeechStatus}>().event, async synthesize(_text: string) {}}; },
      provideKeywordRecognitionSession() { return {onDidChange: new ash.EventEmitter<{status: ash.KeywordRecognitionStatus}>().event}; }
    })
  );
  // @ts-expect-error Ash command registration uses register.
  ash.commands.registerCommand('legacy', () => undefined);
  // @ts-expect-error Ash command execution uses execute.
  ash.commands.executeCommand('legacy');
  // @ts-expect-error The SDK has no generic backend request escape.
  void ash.backend;
  // @ts-expect-error Editors are exposed through domain operations.
  void ash.editors;
  // @ts-expect-error Completion commands are not implemented by the host.
  new ash.CompletionItem('unsupported').command = {command: 'example.read', title: 'Read'};
  // @ts-expect-error This completion kind is not supported by the host.
  void ash.CompletionItemKind.Color;
}
`);
		const guide = await readFile(join(repository, 'crates/skills/assets/ash-mod-creator/SKILL.md'), 'utf8');
		const examples = Array.from(guide.matchAll(/```ts\r?\n([^]*?)\r?\n```/gu), match => match[1]);
		const counter = examples.find(code => code.includes('export function activate('));
		assert.ok(counter, 'The Mod authoring guide must include the TypeScript counter');
		await writeFile(join(project, 'counter.ts'), counter);
		await writeFile(join(project, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', types: [], lib: ['ES2022'], outDir: 'dist' }, include: ['extension.ts', 'counter.ts'] }));
		const require = createRequire(import.meta.url);
		const compiler = resolve(dirname(require.resolve('@ash/typescript-compiler/package.json')), 'bin/tsc');
		const built = spawnSync(process.execPath, [compiler, '--project', join(project, 'tsconfig.json')], { cwd: project, encoding: 'utf8', timeout: 30_000 });
		assert.ifError(built.error);
		assert.equal(built.status, 0, built.stdout + built.stderr);
		const compiled = await readFile(join(project, 'dist/extension.js'), 'utf8');
		assert.match(compiled, /from ['"]@ash\/sdk['"]/u);
		assert.doesNotMatch(compiled, /src\/ash|Cargo|vscode/u);
		assert(!compiled.includes(repository));
		// Compile the real home effect against the same package with only Worker globals.
		const snow = join(project, 'snow');
		await cp(join(repository, 'extensions/snow/browser'), snow, { recursive: true });
		const homeEffect = examples.find(code => code.includes('export function createHomeEffect('));
		assert.ok(homeEffect, 'The Mod authoring guide must include the Worker entry');
		await writeFile(join(snow, 'homeEffect.ts'), homeEffect);
		const sdkGuide = await readFile(join(installed, 'README.md'), 'utf8');
		const virtualScene = /### Virtual scenes[^]*?```ts\r?\n([^]*?)\r?\n```/u.exec(sdkGuide);
		assert.ok(virtualScene, 'The packed SDK must include the virtual scene example');
		await writeFile(join(snow, 'virtualScene.ts'), virtualScene[1]);
		await writeFile(join(snow, 'animation.ts'), `
			import type { ModAnimationSurface, ModAnimationRenderer } from '@ash/sdk';
			export function render(surface: ModAnimationSurface): ModAnimationRenderer {
				return surface.animate({
					update({ layout }) {
						// @ts-expect-error Only the home effect layout includes a composer.
						void layout.composer;
						return { state: layout.width };
					},
					draw2D(ctx, width) { ctx.fillRect(0, 0, width, 1); },
				});
			}
		`);
		await writeFile(join(snow, 'tsconfig.json'), JSON.stringify({ extends: '../tsconfig.json', compilerOptions: { lib: ['ES2022', 'WebWorker'], noEmit: true }, include: ['*.ts'] }));
		const worker = spawnSync(process.execPath, [compiler, '--project', join(snow, 'tsconfig.json')], { cwd: snow, encoding: 'utf8', timeout: 30_000 });
		assert.ifError(worker.error);
		assert.equal(worker.status, 0, worker.stdout + worker.stderr);
		// Compile the maintained author example as shipped, using the installed SDK
		// above it rather than the checkout's TypeScript paths or node_modules.
		const example = join(project, 'inspect');
		await mkdir(example);
		for (const name of ['extension.ts', 'package.json', 'tsconfig.json']) {
			await copyFile(join(repository, 'examples/extensions/inspect', name), join(example, name));
		}
		const exampleBuild = spawnSync(process.execPath, [compiler, '--project', join(example, 'tsconfig.json')], { cwd: example, encoding: 'utf8', timeout: 30_000 });
		assert.ifError(exampleBuild.error);
		assert.equal(exampleBuild.status, 0, exampleBuild.stdout + exampleBuild.stderr);
		const exampleScript = await readFile(join(example, 'dist/extension.js'), 'utf8');
		assert.match(exampleScript, /from ['"]@ash\/sdk['"]/u);
		assert.doesNotMatch(exampleScript, /src\/ash|Cargo|vscode/u);
		// Successful installation does not grant a standalone Node program any
		// product authority. The host must provide the current extension's bridge.
		execFileSync(process.execPath, ['--input-type=module', '-e', `
import assert from 'node:assert/strict';
import * as ash from '@ash/sdk';
assert.throws(() => ash.commands.register('outside.read', () => undefined), /Ash.*host|unavailable|not.*host/i);
await assert.rejects(async () => ash.files.readTextFile('notes.txt'), /Ash.*host|unavailable|not.*host/i);
`], { cwd: project, stdio: 'pipe', timeout: 10_000 });
	} finally { await rm(directory, { recursive: true, force: true }); }
});
