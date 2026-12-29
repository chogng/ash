import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { JSDOM } from 'jsdom';
import { suite, test } from 'mocha';
import { QuickAccess } from '../../../../../test/automation/quickaccess.js';
import { useBrowserTests } from '../../../../../test/unit/browser/context.js';
import { modsExtensionPoint, parseExtensionManifest } from '../../../workbench/services/extensions/common/extensionManifest.js';
import { BrowserStorageService } from '../../../workbench/services/storage/browser/storageService.js';
import { parseSlashParameters, suggestSlashParameters } from '../../../workbench/contrib/chat/common/slashCommandParameters.js';
import { encodeScene, recipeId, resolveScene, resolveThemeCommand, selectScene, storedScene, ThemeLibrary, themeParameters } from '../../contrib/mods/browser/themeCatalog.js';
import { sceneImageSize } from '../../contrib/mods/browser/sceneBackdrop.js';
import { parseThemeRecipe } from '../../contrib/mods/browser/themeRecipe.js';

async function themeExample(kind: 'dynamic' | 'interface' = 'dynamic'): Promise<string> {
	const guide = await readFile('crates/skills/assets/ash-theme-creator/SKILL.md', 'utf8');
	const fence = [...guide.matchAll(/```ash-theme\r?\n[^]*?\r?\n```/gu)].find(match => match[0].includes('"effect":"interface"') === (kind === 'interface'));
	assert.ok(fence);
	return fence[0];
}

test('the bundled creator example parses without accepting executable content or unbounded art', async () => {
	const example = parseThemeRecipe((await themeExample()).split(/\r?\n/).slice(1, -1).join('\n'));
	assert.ok(example);
	assert.equal(example.scope, 'global');
	const recipe = (changes: object) => parseThemeRecipe(JSON.stringify({ ...example, ...changes }));
	assert.equal(recipe({ script: 'run()' }), undefined);
	assert.equal(recipe({ palette: ['url(https://example.org)', ...example.palette.slice(1)] }), undefined);
	assert.equal(recipe({ particles: 'unbounded' }), undefined);
	for (const scope of ['system', 'conversation', 'window', 'all']) assert.equal(recipe({ scope }), undefined);
	assert.equal(recipe({ scope: 'code' })?.scope, 'code');
	assert.equal(recipe({ coverage: undefined }), undefined);
	assert.equal(recipe({ coverage: 'content' })?.coverage, 'content');
	assert.equal(recipe({ coverage: 'window' })?.coverage, 'window');
	assert.equal(recipe({ coverage: 'sidebar' }), undefined);
	assert.equal(recipe({ coverage: 'default' }), undefined);
	assert.equal(recipe({ motif: ['.2.', '.1.', '...3'] }), undefined);
	assert.equal(recipe({ motif: Array(64).fill('...') }), undefined);
	assert.ok(recipe({ motif: ['.2.', '121', '.3.'] }));
	assert.equal(parseThemeRecipe(' '.repeat(2049)), undefined);
});

test('interface recipes accept only four literal colors and no artwork or style fields', async () => {
	const example = parseThemeRecipe((await themeExample('interface')).split(/\r?\n/).slice(1, -1).join('\n'));
	assert.ok(example && example.effect === 'interface');
	const recipe = (changes: object) => parseThemeRecipe(JSON.stringify({ ...example, ...changes }));
	assert.equal(recipe({ palette: ['#aaaaaa'] }), undefined);
	assert.equal(recipe({ palette: ['var(--ash-border)', ...example.palette.slice(1)] }), undefined);
	assert.equal(recipe({ particles: 'stars' }), undefined);
	assert.equal(recipe({ style: 'display:none' }), undefined);
	assert.equal(recipe({ layers: [] }), undefined);
});

test('scene coverage persists separately from artwork and requires a valid choice', async () => {
	const recipe = parseThemeRecipe((await themeExample()).split(/\r?\n/).slice(1, -1).join('\n'))!;
	const id = recipeId({ ...recipe, coverage: 'content' });
	assert.deepEqual(storedScene(encodeScene({ id, coverage: 'window' })), { id, coverage: 'window' });
	assert.equal(storedScene(encodeScene({ id }))?.id, id);
	assert.equal(storedScene(id), undefined);
	assert.equal(storedScene('sidebar:' + id), undefined);
	assert.equal(storedScene('content:'), undefined);
	assert.equal(storedScene('')?.id, '');
	assert.equal(storedScene(undefined), undefined);
});

test('project overrides take precedence over mode and global themes, including explicit opt-out', () => {
	const profile = { id: 'profile' };
	const mode = { id: 'shared', coverage: 'window' } as const;
	const project = { id: 'shared', coverage: 'content' } as const;
	const off = { id: '' };
	assert.equal(resolveScene(undefined, undefined, profile), profile);
	assert.equal(resolveScene(undefined, mode, profile), mode);
	assert.equal(resolveScene(project, mode, profile), project);
	assert.equal(resolveScene(off, mode, profile), off);
	assert.equal(resolveScene(undefined, off, profile), off);
	assert.deepEqual(selectScene('shared', project), project);
	assert.equal(selectScene('other', project)?.coverage, undefined);
	assert.equal(selectScene('shared', project, 'default')?.coverage, undefined);
});

test('direct theme arguments match complete labels, mode names, scene keys and unambiguous projects', () => {
	const scenes = [{ id: 'one', key: 'ocean', label: 'Blue' }, { id: 'two', key: 'reef', label: 'Blue Hour' }];
	const projects = [
		{ name: 'Test Suite', id: 'p1', archived: false }, { name: 'Chat', id: 'p2', archived: false },
		{ name: 'Old', id: 'p3', archived: true },
	];
	const parameters = themeParameters(() => scenes.map(item => item.label), async () => projects.map(item => item.name));
	const resolve = (input: string) => resolveThemeCommand(parseSlashParameters(parameters, input), scenes, projects);
	assert.deepEqual(resolve('blue hour'), { scope: 'global', value: 'two' });
	assert.deepEqual(resolve('reef CHAT'), { scope: 'chat', value: 'two' });
	assert.deepEqual(resolve('Blue Hour code'), { scope: 'code', value: 'two' });
	assert.deepEqual(resolve('Blue  Hour Test Suite'), { scope: 'project', value: 'two', project: 'p1' });
	assert.deepEqual(resolve('Blue @Chat'), { scope: 'project', value: 'one', project: 'p2' });
	assert.deepEqual(resolve('"Blue Hour" --project "Test Suite" --mode code'), { scope: 'project-code', value: 'two', project: 'p1' });
	assert.deepEqual(resolve('reef --mode chat --project "Test Suite"'), { scope: 'project-chat', value: 'two', project: 'p1' });
	assert.deepEqual(resolve('Blue --project Chat'), { scope: 'project', value: 'one', project: 'p2' });
	assert.deepEqual(resolve('Blue Hour --coverage content'), { scope: 'global', value: 'two', coverage: 'content' });
	assert.deepEqual(resolve('reef code --coverage default'), { scope: 'code', value: 'two', coverage: 'default' });
	assert.deepEqual(resolve('reef --coverage window --mode chat --project "Test Suite"'), { scope: 'project-chat', value: 'two', project: 'p1', coverage: 'window' });
	for (const input of ['reef --coverage', 'reef --coverage sidebar', 'reef --coverage window --coverage content', 'off --coverage content', 'inherit --coverage default']) {
		assert.deepEqual(resolve(input), { error: 'arguments' });
	}
	assert.deepEqual(resolve('inherit --project Chat --mode chat'), { scope: 'project-chat', project: 'p2', value: undefined });
	assert.deepEqual(resolve('off --mode code'), { scope: 'code', value: '' });
	for (const input of ['reef --mode', 'reef --mode chat --mode code', 'reef --mode bad', 'reef --project "Test Suite', 'reef --delete']) {
		assert.deepEqual(resolve(input), { error: 'arguments' });
	}
	assert.deepEqual(resolve('inherit Test Suite'), { scope: 'project', value: undefined, project: 'p1' });
	assert.deepEqual(resolve('off code'), { scope: 'code', value: '' });
	assert.deepEqual(resolve('Blue Old'), { error: 'project' });
	assert.deepEqual(resolve('missing'), { error: 'theme' });
	projects.push({ ...projects[0], id: 'p4' });
	assert.deepEqual(resolve('reef Test Suite'), { error: 'ambiguous' });
	scenes.push({ id: 'three', label: 'Blue', key: 'more' });
	assert.deepEqual(resolve('Blue'), { error: 'ambiguous' });
});

test('off and inherit remain commands when installed or saved themes use those keys and labels', () => {
	const scenes = [
		{ id: 'one', key: 'inherit', label: ' Off ' },
		{ id: 'two', key: 'off', label: 'INHERIT' },
		{ id: 'three', key: 'island', label: 'Off Grid' },
	];
	const parameters = themeParameters(() => scenes.map(item => item.label), async () => []);
	const resolve = (input: string) => resolveThemeCommand(parseSlashParameters(parameters, input), scenes, [{ id: 'p', name: 'Example', archived: false }]);
	assert.deepEqual(resolve('off'), { scope: 'global', value: '' });
	assert.deepEqual(resolve('OFF code'), { scope: 'code', value: '' });
	assert.deepEqual(resolve('inherit chat'), { scope: 'chat', value: undefined });
	assert.deepEqual(resolve('Inherit --project Example --mode code'), { scope: 'project-code', project: 'p', value: undefined });
	assert.deepEqual(resolve('Off Grid'), { scope: 'global', value: 'three' });
});

test('theme project suggestions follow the requested mode', async () => {
	const parameters = themeParameters(() => ['Blue'], async mode => [mode === 'code' ? 'Code project' : 'Chat project']);
	const input = 'Blue --mode CODE --project ';
	const completion = await suggestSlashParameters(parameters, input, input.length);
	assert.deepEqual(completion?.items.map(item => item.label), ['Code project']);
});

test('personal themes keep renamed artwork and remember deletions across reloads without eviction', async () => {
	const environment = new JSDOM('', { url: 'https://ash.test' });
	const options = { ownerWindow: environment.window as unknown as Window, workspaceId: 'themes', flushInterval: 0 };
	const example = parseThemeRecipe((await themeExample()).split(/\r?\n/).slice(1, -1).join('\n'))!;
	const ids = Array.from({ length: 80 }, (_, i) => recipeId({ ...example, name: 'Art ' + i }));
	try {
		{
			using storage = new BrowserStorageService(options);
			const library = new ThemeLibrary(storage);
			library.add([...ids, 'broken']);
			assert.equal(library.read().length, 80);
			library.rename(ids[0], 'Midnight');
			library.remove(ids[1]);
		}
		using storage = new BrowserStorageService(options);
		const library = new ThemeLibrary(storage);
		library.add(ids);
		assert.equal(library.read().length, 79);
		assert.equal(library.get(ids[0])?.name, 'Midnight');
		assert.equal(library.get(ids[1]), undefined);
		assert.equal(library.get(ids[79])?.name, 'Art 79');
		library.add([ids[1]], true);
		assert.equal(library.get(ids[1])?.name, 'Art 1');
	} finally {
		environment.window.close();
	}
});

test('built-in themes default to the content area and contribute bounded artwork without code or commands', async () => {
	const root = 'extensions/theme-examples/';
	const source = await readFile(root + 'package.json', 'utf8');
	const data = JSON.parse(source);
	assert.equal(data.main, undefined);
	assert.equal(data.browser, undefined);
	const mod = parseExtensionManifest(source, { ...data, id: 'ash.theme-examples' }).contributes.mods[0]!;
	assert.equal(mod.gallery, undefined);
	assert.equal(mod.commands, undefined);
	assert.equal(mod.scenes.length, 7);
	for (const scene of mod.scenes) assert.equal(scene.coverage, 'content', scene.id);
	const scene = mod.scenes[0]!;
	assert.ok(!scene.art);
	assert.equal(scene.sprites.length, 2);
	const still = await readFile(root + scene.still);
	assert.equal(sceneImageSize(still), 960 * 640);
	const animated = Buffer.from(still);
	animated.write('acTL', 37);
	assert.throws(() => sceneImageSize(animated));
	const oversized = Buffer.from(still);
	oversized.writeUInt32BE(50000, 16);
	assert.throws(() => sceneImageSize(oversized));
});

test('a home effect can only declare a standalone toggle without commands, menus or slot selection', async () => {
	const manifest = JSON.parse(await readFile('extensions/snow/package.json', 'utf8'));
	assert.deepEqual(manifest.ashUiTargets, ['agents']);
	assert.equal(manifest.main, undefined);
	assert.equal(manifest.ashDistribution, undefined);
	assert.deepEqual(Object.keys(manifest.contributes), ['mods']);
	const descriptor = { ...manifest, id: 'ash.snow' };
	for (const extra of [{ commands: [{ command: 'example', title: 'Example' }] }, { menus: {} }]) {
		assert.throws(() => parseExtensionManifest(JSON.stringify({ ...manifest, contributes: { ...manifest.contributes, ...extra } }), descriptor));
	}
	const [mod] = manifest.contributes.mods;
	assert.equal(modsExtensionPoint.validate([mod])[0]!.homeEffect?.icon, 'snowflake');
	for (const extra of [{ commands: ['toggle'] }, { scenes: [] }, { menus: [] }, { slot: 'sidebar' }]) {
		assert.throws(() => modsExtensionPoint.validate([{ ...mod, ...extra }]));
		assert.throws(() => modsExtensionPoint.validate([{ ...mod, homeEffect: { ...mod.homeEffect, ...extra } }]));
	}
	assert.throws(() => modsExtensionPoint.validate([mod, { id: 'another', apiVersion: 1, commands: ['toggle'] }]));
});

test('scene manifests reject unsafe resources, unsupported code, excessive motion and duplicate IDs', () => {
	const scene = { id: 'reef', label: 'Reef', coverage: 'window', still: 'art/reef.png' };
	const parse = (scenes: unknown[]) => parseExtensionManifest(JSON.stringify({
		name: 'demo', publisher: 'ash', version: '1', contributes: { mods: [{ id: 'ocean', apiVersion: 1, scenes }] },
	}), { id: 'ash.demo', publisher: 'ash', name: 'demo', version: '1' });
	assert.equal(parse([scene]).contributes.mods[0]!.scenes[0]!.still, 'art/reef.png');
	assert.equal(parse([{ ...scene, coverage: 'content' }]).contributes.mods[0]!.scenes[0]!.coverage, 'content');
	assert.equal(parse([{ ...scene, shortLabel: 'Sea' }]).contributes.mods[0]!.scenes[0]!.shortLabel, 'Sea');
	assert.throws(() => parse([{ ...scene, shortLabel: 123 }]));
	assert.throws(() => parse([{ ...scene, coverage: undefined }]));
	assert.throws(() => parse([{ ...scene, coverage: 'sidebar' }]));
	assert.throws(() => parse([scene, scene]));
	assert.throws(() => parse([{ ...scene, still: '../outside.png' }]));
	assert.throws(() => parse([{ ...scene, still: 'https://example.org/outside.png' }]));
	assert.throws(() => parse([{ ...scene, script: 'extension.js' }]));
	assert.throws(() => parse([{ ...scene, motion: { kind: 'drift', layer: scene.still, periodMs: 1 } }]));
});

async function modExample(): Promise<string> {
	const guide = await readFile('crates/skills/assets/ash-mod-creator/SKILL.md', 'utf8');
	const fence = /```ash-mod\r?\n[^]*?\r?\n```/u.exec(guide);
	assert.ok(fence);
	return fence[0];
}

test('the Mod authoring example uses the installed contract and rejects unsafe artwork and command collisions', async () => {
	const example = JSON.parse((await modExample()).split(/\r?\n/).slice(1, -1).join('\n'));
	const parse = (change: object) => modsExtensionPoint.validate([{ ...example, ...change }]);
	assert.equal(parse({})[0]?.scenes[0].art?.layers?.length, 2);
	assert.equal(parse({})[0]?.scenes[1].coverage, 'content');
	assert.throws(() => parse({ gallery: { command: 'bad/command', title: 'Bad' } }));
	assert.throws(() => modsExtensionPoint.validate([example, { ...example, id: 'other' }]));
	const first = example.scenes[0];
	assert.equal(parse({ scenes: [{ ...first, coverage: 'window' }] })[0]?.scenes[0].coverage, 'window');
	for (const coverage of [undefined, 'default', 'global', '.ash-workbench-sidebar', null, true, ['content']]) {
		assert.throws(() => parse({ scenes: [{ ...first, coverage }] }));
	}
	assert.throws(() => parse({ scenes: [{ ...first, art: { ...first.art, coverage: 'content' } }] }));
	assert.throws(() => parse({ scenes: [{ ...first, still: 'art/sky.png' }] }));
	const shape = first.art.layers[0];
	for (const layers of [
		Array(7).fill(shape), [{ ...shape, path: 'M 0 0 <script>' }], [{ ...shape, fill: 'url(https://example.com)' }],
		[{ ...shape, motion: { x: 0, y: 1, periodMs: 10 } }], [{ ...shape, onload: 'script' }], [{ ...shape, path: 'M 0 0 Q 0 1' }],
	]) {
		assert.throws(() => parse({ scenes: [{ ...first, art: { ...first.art, layers } }] }));
	}
});

test('commands can be declared without scenes and cannot conflict with other Mod declarations', () => {
	const mod = { id: 'counter', apiVersion: 1, commands: ['count'] };
	assert.deepEqual(modsExtensionPoint.validate([mod])[0]?.scenes, []);
	for (const commands of [[], ['bad-'], ['bad/command'], ['same', 'same'], Array.from({ length: 17 }, (_, i) => 'a' + i)]) {
		assert.throws(() => modsExtensionPoint.validate([{ ...mod, commands }]));
	}
	assert.throws(() => modsExtensionPoint.validate([mod, { ...mod, id: 'other' }]));
	assert.throws(() => modsExtensionPoint.validate([{ ...mod, gallery: { command: 'other', title: 'Gallery' } }]));
});

suite('Agent Window conversation scenes', () => {
	const browser = useBrowserTests();

	async function enter(command: string): Promise<void> {
		const { page } = browser;
		await page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor').getByRole('textbox').focus();
		await page.keyboard.insertText(command);
		await page.keyboard.press('Enter');
	}

	async function menuColors(name: string) {
		const { page } = browser;
		await page.getByRole('button', { name, exact: true }).click();
		const menu = page.locator('.ash-context-view-menu:visible');
		const item = menu.getByRole('menuitem').first();
		await item.hover();
		const colors = await menu.evaluate(node => [node, ...node.querySelectorAll('[role="menuitem"]')].map(element => {
			const style = getComputedStyle(element);
			return [style.color, style.backgroundColor, style.borderColor, style.boxShadow];
		}));
		await page.keyboard.press('Escape');
		await expect(menu).toHaveCount(0);
		return colors;
	}

	for (const mode of ['Chat', 'Code']) test(`${mode} scopes raised surfaces to the scene and keeps menus on the window theme`, async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&multiHost&emptyEditorArea&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await page.evaluate(async theme => {
			document.documentElement.dataset.windowMaterial = 'sidebar-vibrancy';
			await window.ashSessionsIntegration.setTheme(theme);
		}, mode === 'Chat' ? 'ash-light' : 'ash-dark');
		if (mode === 'Code') await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code' }).click();
		await page.evaluate(async () => {
			await window.ashSessionsIntegration.multiHost!.open('Host A');
			await window.ashSessionsIntegration.showEmptyEditorArea!();
		});
		const form = page.locator('.ash-sessions-chat-slot.active .ash-sessions-chat-input-card');
		const control = page.locator('.ash-window-mode-control');
		const color = () => form.evaluate(element => getComputedStyle(element).backgroundColor);
		const original = await color();
		const menu = await menuColors('Add context');
		await enter('/theme lagoon --coverage content');
		await expect(form).not.toHaveCSS('background-color', original);
		const raised = await color();
		assert.match(raised, /^rgb\(/);
		await expect(control).toHaveCSS('background-color', original, { pseudo: 'before' });
		await enter('/theme');
		const gallery = page.locator('.ash-scene-gallery');
		await expect(gallery).toHaveCSS('background-color', raised);
		await expect(gallery).toHaveCSS('border-color', await form.evaluate(node => getComputedStyle(node).borderColor));
		await gallery.getByRole('combobox', { name: 'Background coverage' }).click();
		await expect(gallery.locator('.ash-select-box-list')).toHaveCSS('background-color', menu[0][1]);
		await page.keyboard.press('Escape');
		await page.keyboard.press('Escape');

		await enter('/theme lagoon --coverage window');
		await expect(control).toHaveCSS('background-color', raised, { pseudo: 'before' });
		await expect(form).toHaveCSS('background-color', raised);
		const sidebar = page.locator('[data-window-material-sidebar]');
		const surface = await sidebar.evaluate(el => getComputedStyle(el).backgroundColor);
		await expect(page.locator('[data-part="editor"]')).toHaveCSS('background-color', surface);
		const divider = await sidebar.locator('.ash-sessions-sidebar-footer').evaluate(el => getComputedStyle(el).borderTopColor);
		await expect(page.locator('.ash-sessions-workbench-layout')).toHaveCSS('border-bottom-color', divider, { pseudo: 'after' });
		await expect(page.locator('.ash-empty-editor-group-add-tab .ash-button').first()).toHaveCSS('border-color', divider);
		assert.deepEqual(await menuColors('Add context'), menu);
		await form.getByRole('textbox').focus();
		await page.keyboard.insertText('/');
		const suggest = page.locator('.stanza-editor-completion.visible');
		await expect(suggest).toHaveCSS('background-color', raised);
		await expect(suggest).toHaveCSS('border-color', await control.evaluate(el => getComputedStyle(el, '::before').borderColor));
		await expect(form).not.toHaveCSS('border-color', await suggest.evaluate(el => getComputedStyle(el).borderColor));
		await page.keyboard.press('Escape');
		await page.keyboard.press('Backspace');
		await enter('/theme off');
		await expect(form).toHaveCSS('background-color', original);
		await expect(control).toHaveCSS('background-color', original, { pseudo: 'before' });
	});

	test('Side Chat follows window coverage and the model picker always uses the base theme', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&multiHost&sideChatHostSwitch&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code' }).click();
		await page.evaluate(async () => {
			await window.ashSessionsIntegration.setTheme('ash-light');
			await window.ashSessionsIntegration.multiHost!.open('Host B');
			await window.ashSessionsIntegration.multiHost!.openSideChat();
		});
		const side = page.locator('.ash-session-side-chat-editor .ash-sessions-chat-input-card');
		const main = page.locator('.ash-sessions-chat-slot.active .ash-sessions-chat-input-card');
		const model = page.locator('.ash-session-side-chat-editor .ash-chat-input-model-action');
		const picker = page.getByRole('dialog', { name: 'Choose a chat model' });
		const base = await side.evaluate(el => getComputedStyle(el).backgroundColor);
		await model.press('ArrowDown');
		await expect(picker).toBeVisible();
		const background = await picker.evaluate(el => getComputedStyle(el).backgroundColor);
		await page.keyboard.press('Escape');
		await enter('/theme lagoon --coverage window');
		await expect(side).not.toHaveCSS('background-color', base);
		const light = await side.evaluate(el => getComputedStyle(el).backgroundColor);
		await expect(main).toHaveCSS('background-color', light);
		await model.press('ArrowDown');
		await expect(picker).toHaveCSS('background-color', background);
		await page.keyboard.press('Escape');
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await expect(side).not.toHaveCSS('background-color', light);
		await expect(main).toHaveCSS('background-color', await side.evaluate(el => getComputedStyle(el).backgroundColor));
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		await enter('/theme lagoon --coverage content');
		await expect(side).toHaveCSS('background-color', base);
		await expect(main).toHaveCSS('background-color', light);
	});

	test('only the selected home effect mounts its layers, survives reload and releases its virtual tiles', async () => {
		const { page } = browser;
		await page.route(/\/fixture(?:-[^/]+)?\.json$/, async route => {
			const response = await route.fetch();
			const fixture = await response.json();
			const snow = fixture.catalog.extensions.find((item: { id: string; }) => item.id === 'ash.snow');
			const manifest = JSON.parse(snow.manifestJson);
			Object.assign(manifest, { name: 'firefly', publisher: 'test', displayName: 'Firefly' });
			manifest.contributes.mods[0].id = 'firefly';
			manifest.contributes.mods[0].homeEffect.turnOff = 'Turn firefly off';
			const manifestJson = JSON.stringify(manifest);
			const manifestSha256 = 'sha256:' + createHash('sha256').update(manifestJson).digest('hex');
			fixture.catalog.extensions.push({ ...snow, name: 'firefly', id: 'test.firefly', publisher: 'test', displayName: 'Firefly', manifestJson, manifestSha256, packageSha256: manifestSha256 });
			const code = `
				export function createHomeEffect(surface) {
					globalThis.liveTiles = 0;
					return surface.scene({
						grid: { columns: 1000, rows: 1000, size: 64,
							create() { globalThis.liveTiles++; return 1; },
							dispose() { globalThis.liveTiles--; }
						},
						update({tiles}) {
							return { layers: [{kind:'dots', color:'#ff0000', points:tiles.flatMap(t=>[t.x+20,t.y+20,4,1])}] };
						}
					});
				}
			`;
			fixture.resources['test.firefly'] = { 'browser/extension.ts': Buffer.from(code).toString('base64') };
			await route.fulfill({ response, json: fixture });
		});
		await page.goto('/sessions.html?homeEffect&catalog&locale=en');
		const canvas = page.locator('.ash-sessions-chat-slot.active > .ash-mod-home-effect > .ash-mod-home-canvas');
		const toggle = page.locator('.ash-sessions-titlebar-right [data-action-id="sessions.homeEffect"] button');
		await expect(toggle).toHaveAccessibleName('Turn snow off');
		const layers = page.locator('.ash-mod-home-effect > canvas');
		const bank = page.locator('.ash-mod-home-effect > .ash-snow-bank');
		await expect(layers).toHaveCount(2);
		await expect(bank).toBeVisible();
		const picker = new QuickAccess(page);
		await picker.runCommand('sessions.selectHomeEffect');
		await picker.select('Firefly');
		await expect(toggle).toHaveAccessibleName('Turn firefly off');
		await expect(layers).toHaveCount(1);
		await expect(bank).toHaveCount(0);
		await expect(canvas).toHaveCount(1);
		await page.reload();
		await expect(toggle).toHaveAccessibleName('Turn firefly off');
		const workers = () => Promise.all(page.workers().map(worker => worker.evaluate(() => Reflect.get(globalThis, 'liveTiles') ?? 0)));
		await expect.poll(async () => (await workers()).some(count => count > 0 && count < 2048)).toBe(true);
		await picker.runCommand('sessions.selectHomeEffect');
		await picker.items.filter({ hasText: /snow/i }).click();
		await expect(toggle).toHaveAccessibleName('Turn snow off');
		await expect(layers).toHaveCount(2);
		await expect(bank).toBeVisible();
		await expect(canvas).toHaveCount(1);
		await expect.poll(async () => (await workers()).every(count => count === 0)).toBe(true);
	});

	test('the built-in home effect draws in its Worker and stays on the new chat page', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?homeEffect&catalog&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const canvas = page.locator('.ash-sessions-chat-slot.active > .ash-mod-home-effect > .ash-mod-home-canvas');
		const toggle = page.locator('.ash-sessions-titlebar-right [data-action-id="sessions.homeEffect"] button');
		await expect(canvas).toBeVisible();
		const edge = page.locator('.ash-snow-bank');
		await expect(edge).toBeVisible();
		await expect(toggle).toHaveAccessibleName('Turn snow off');
		await expect(toggle.locator('[data-ash-icon-id="snowflake"]')).toBeVisible();
		const worker = page.workers().find(w => w.url().includes('extensionHostWorker'))!;
		assert.equal(await worker.evaluate(() => '__ashRequest' in globalThis || '__ashInitialization' in globalThis), false);
		const pixels = () => canvas.evaluate(node => {
			const source = node as HTMLCanvasElement;
			const copy = document.createElement('canvas');
			copy.width = source.width;
			copy.height = source.height;
			const ctx = copy.getContext('2d')!;
			ctx.drawImage(source, 0, 0);
			const data = ctx.getImageData(0, 0, copy.width, copy.height).data;
			let count = 0;
			for (let i = 3; i < data.length; i += 4) if (data[i]) count++;
			return count;
		});
		await expect.poll(pixels).toBeGreaterThan(80);
		await browser.info.attach('home.png', { body: await page.screenshot(), contentType: 'image/png' });
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect(edge).toBeHidden();
		await expect.poll(pixels).toBeGreaterThan(80);
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.colorTheme', 'ash-high-contrast-dark'));
		await expect(canvas).toHaveCount(0);
		await expect(edge).toHaveCount(0);
		await expect(toggle).toHaveCount(0);
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.colorTheme', 'ash-dark'));
		await expect.poll(pixels).toBeGreaterThan(80);
		await expect(edge).toHaveCount(0);
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await expect(edge).toBeVisible();
		await toggle.click();
		await expect(page.locator('.ash-mod-home-effect')).toHaveCount(0);
		await expect(edge).toHaveCount(0);
		await expect(canvas).toHaveCount(0);
		await expect(toggle.locator('[data-ash-icon-id="snowflake-off"]')).toBeVisible();
		await expect(toggle).toHaveAccessibleName('Turn snow on');
		await page.reload();
		await expect(toggle).toHaveAccessibleName('Turn snow on');
		await expect(canvas).toHaveCount(0);
		await toggle.click();
		await expect.poll(pixels).toBeGreaterThan(80);
		await page.goto('/sessions.html?homeEffect&multiHost&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.newSession"] button').click();
		await expect(canvas).toBeVisible();
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await expect(toggle).toHaveCount(0);
		await expect(canvas).toHaveCount(0);
	});

	test('the snow home effect wraps the composer edge with shaded grains and leaves the editor clear', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?homeEffect&catalog&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.colorTheme', 'ash-dark'));
		const edge = page.locator('.ash-snow-bank');
		await expect(edge).toBeVisible();
		const worker = page.workers().find(w => w.url().includes('extensionHostWorker'))!;
		// Advance the actual Worker clock in small batches to reach a deep bank.
		await worker.evaluate(() => {
			const frame = requestAnimationFrame;
			let time = performance.now(), remaining = 1200;
			globalThis.requestAnimationFrame = callback => {
				if (remaining-- > 0 && remaining % 32) {
					callback(time += 250);
					return 0;
				}
				return frame(() => callback(time += 250));
			};
		});
		const sample = () => edge.evaluate(node => {
			const source = node as HTMLCanvasElement;
			const card = node.closest('.ash-sessions-chat-slot')!.querySelector('form.ash-sessions-chat-input-card')!;
			const bounds = node.getBoundingClientRect(), box = card.getBoundingClientRect();
			const copy = document.createElement('canvas');
			copy.width = bounds.width;
			copy.height = bounds.height;
			const ctx = copy.getContext('2d')!;
			ctx.drawImage(source, 0, 0, copy.width, copy.height);
			const y = Math.round(box.top - bounds.top);
			const pixels = ctx.getImageData(32, y - 6, copy.width - 64, 8).data;
			const colors = new Set<number>();
			for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] === 255) colors.add(pixels[i]);
			return {
				shades: colors.size,
				overlap: ctx.getImageData(32, y + 1, copy.width - 64, 1).data.some((v, i) => i % 4 === 3 && v > 128),
				clear: bounds.bottom <= box.top + parseFloat(getComputedStyle(card).paddingTop) && getComputedStyle(node).pointerEvents === 'none',
			};
		});
		await expect.poll(sample).toMatchObject({ overlap: true, clear: true });
		await expect.poll(async () => (await sample()).shades).toBeGreaterThan(4);
		const original = await edge.elementHandle();
		await page.setViewportSize({ width: 720, height: 660 });
		await expect.poll(sample).toMatchObject({ overlap: true, clear: true });
		await expect.poll(() => edge.evaluate(node => {
			const card = node.closest('.ash-sessions-chat-slot')!.querySelector('form.ash-sessions-chat-input-card')!;
			return node.getBoundingClientRect().width - card.getBoundingClientRect().width;
		})).toBe(8);
		assert.ok(await original!.evaluate(node => node.isConnected));
	});

	test('resetting Snow replaces both snow profiles and releases the delayed ground layer', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?homeEffect&catalog&locale=en');
		const toggle = page.locator('[data-action-id="sessions.homeEffect"] button');
		const bank = page.locator('.ash-mod-home-effect > .ash-snow-bank');
		const ground = page.locator('.ash-mod-home-effect > .ash-snow-ground');
		const sample = async () => {
			await expect(bank).toBeVisible();
			await expect(ground).toHaveCount(0);
			const worker = page.workers().find(w => w.url().includes('extensionHostWorker'))!;
			// Advance the same amount on each mount, then let the normal clock resume.
			await worker.evaluate(() => new Promise<void>(resolve => {
				const frame = requestAnimationFrame;
				let time = performance.now(), remaining = 3460;
				globalThis.requestAnimationFrame = callback => {
					if (!remaining--) {
						globalThis.requestAnimationFrame = frame;
						resolve();
						return frame(callback);
					}
					if (remaining % 48 === 0) return frame(() => callback(time += 250));
					callback(time += 250);
					return 0;
				};
			}));
			await expect(ground).toBeVisible();
			const profile = (layer: typeof ground) => layer.evaluate(node => {
				const root = node.parentElement!.getBoundingClientRect();
				const rect = node.getBoundingClientRect();
				const copy = document.createElement('canvas');
				copy.width = rect.width;
				copy.height = rect.height;
				const ctx = copy.getContext('2d')!;
				ctx.drawImage(node as HTMLCanvasElement, 0, 0, copy.width, copy.height);
				const pixels = ctx.getImageData(0, 0, copy.width, copy.height).data;
				const shades = new Set<number>();
				const depths: number[] = [];
				for (let x = 0; x < copy.width; x += 4) {
					let height = 0;
					for (let y = 0; y < copy.height; y++) {
						const i = 4 * (y * copy.width + x);
						if (pixels[i + 3] < 128) continue;
						shades.add(pixels[i]);
						height++;
					}
					depths.push(height);
				}
				return { depths, shades: shades.size, aligned: rect.width === root.width && Math.abs(rect.bottom - root.bottom) < 1 };
			});
			await expect.poll(async () => (await profile(ground)).shades).toBeGreaterThan(4);
			const bottom = await profile(ground);
			assert.ok(bottom.aligned);
			return { bank: (await profile(bank)).depths, ground: bottom.depths };
		};
		const first = await sample();
		await toggle.click();
		await expect(ground).toHaveCount(0);
		await toggle.click();
		const second = await sample();
		assert.notDeepEqual(first.ground, second.ground);
		assert.notDeepEqual(first.bank, second.bank);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect(ground).toBeHidden();
		await toggle.click();
		await expect(ground).toHaveCount(0);
	});

	test('a Canvas 2D home effect animates and masks the composer without its own frame loop', async () => {
		const { page } = browser;
		// Replace only the test package's entry, keeping the real mount, Worker and input.
		const firefly = `
			export function createHomeEffect(surface) {
				let x = 0;
				return surface.animate({
					update({ layout, delta }) {
						x = (x + delta * 60) % 80;
						return { state: layout.reducedMotion ? 0 : x };
					},
					draw2D(ctx, x, { layout }) {
						ctx.fillStyle = '#ffcf40';
						ctx.fillRect(x, 2, 4, 4);
						ctx.fillRect(layout.composer.x, layout.composer.y, 16, 16);
					},
				});
			}
		`;
		await page.route(/\/fixture(?:-[^/]+)?\.json$/, async route => {
			const response = await route.fetch();
			const fixture = await response.json();
			fixture.resources['ash.snow']['browser/extension.ts'] = Buffer.from(firefly).toString('base64');
			await route.fulfill({ response, json: fixture });
		});
		await page.goto('/sessions.html?homeEffect&catalog&locale=en');
		const canvas = page.locator('.ash-sessions-chat-slot.active > .ash-mod-home-effect > .ash-mod-home-canvas');
		const sample = () => canvas.evaluate(node => {
			const source = node as HTMLCanvasElement;
			const box = source.closest('.ash-sessions-chat-slot')!.querySelector('form.ash-sessions-chat-input-card')!.getBoundingClientRect();
			const bounds = source.getBoundingClientRect();
			const copy = document.createElement('canvas');
			copy.width = source.clientWidth;
			copy.height = source.clientHeight;
			const ctx = copy.getContext('2d')!;
			ctx.drawImage(source, 0, 0, copy.width, copy.height);
			const pixels = ctx.getImageData(0, 3, 84, 1).data;
			const index = pixels.findIndex((alpha, i) => i % 4 === 3 && alpha > 128);
			return {
				x: Math.floor(index / 4),
				inside: ctx.getImageData(box.left - bounds.left + 5, box.top - bounds.top + 5, 1, 1).data[3],
			};
		});
		await expect.poll(async () => (await sample()).x).toBeGreaterThan(3);
		assert.equal((await sample()).inside, 0);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect.poll(sample).toEqual({ x: 0, inside: 0 });
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await expect.poll(async () => (await sample()).x).toBeGreaterThan(3);
	});

	test('the home effect reuses the same two canvases as snow density changes', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1280, height: 800 });
		await page.goto('/sessions.html?homeEffect&catalog&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.colorTheme', 'ash-light'));
		const canvas = page.locator('.ash-sessions-chat-slot.active > .ash-mod-home-effect > .ash-mod-home-canvas');
		await expect(canvas).toBeVisible();
		const primary = await canvas.elementHandle();
		const worker = page.workers().find(w => w.url().includes('extensionHostWorker'))!;
		const supported = await worker.evaluate(() => {
			const probe = new OffscreenCanvas(1, 1).getContext('webgl2', { failIfMajorPerformanceCaveat: true });
			probe?.getExtension('WEBGL_lose_context')?.loseContext();
			return !!probe;
		});
		const large = { width: 2400, height: 1400 };
		await page.setViewportSize(large);
		await expect.poll(() => canvas.evaluate(node => (node as HTMLCanvasElement).width)).toBeGreaterThan(1800);
		if (supported) await expect.poll(() => primary!.evaluate(node => node.isConnected)).toBe(false);
		const second = await canvas.elementHandle();
		await page.setViewportSize({ width: 1280, height: 800 });
		await expect.poll(() => primary!.evaluate(node => node.isConnected)).toBe(true);
		await page.setViewportSize(large);
		await expect.poll(() => second!.evaluate(node => node.isConnected)).toBe(true);
		await expect(canvas).toHaveCount(1);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect.poll(() => primary!.evaluate(node => node.isConnected)).toBe(true);
	});

	test('a home effect settles a pending alternate canvas request on failure or disposal', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?homeEffect&catalog&locale=en');
		await expect(page.locator('.ash-mod-home-canvas')).toBeVisible();
		const url = page.workers().find(worker => worker.url().includes('extensionHostWorker'))!.url();
		const results = await page.evaluate(async url => {
			const worker = new Worker(url, { type: 'module' });
			const entryPoint = URL.createObjectURL(new Blob([`
				export function createHomeEffect(surface) {
					const request = surface.getAlternateCanvas();
					const same = request === surface.getAlternateCanvas();
					let disposed = false;
					request.then(canvas => postMessage({ same, unavailable: canvas === undefined, disposed }));
					return { layout() {}, pointer() {}, dispose() { disposed = true; } };
				}
			`], { type: 'text/javascript' }));
			const next = () => new Promise<unknown>((resolve, reject) => {
				worker.onmessage = event => resolve(event.data);
				worker.onerror = event => reject(new Error(event.message));
			});
			try {
				const activated = next();
				worker.postMessage({ type: 'activate', id: 1, homeRegistration: 'ash.mod.test', entryPoint });
				const results = [await activated];
				for (const type of ['alternateCanvas', 'dispose']) {
					const { port1, port2 } = new MessageChannel();
					try {
						const canvas = new OffscreenCanvas(1, 1);
						const response = next();
						port1.onmessage = event => {
							results.push(event.data);
							port1.postMessage({ type });
						};
						worker.postMessage({ type: 'homeEffect', canvas, port: port2 }, [canvas, port2]);
						results.push(await response);
					} finally { port1.close(); }
				}
				return results;
			} finally {
				worker.terminate();
				URL.revokeObjectURL(entryPoint);
			}
		}, url);
		assert.deepEqual(results, [
			{ id: 1, success: true, result: [{ kind: 'dataChannel', registrationId: 'ash.mod.test', channelId: 'mod.ui.v1' }] },
			{ type: 'requestAlternateCanvas' },
			{ same: true, unavailable: true, disposed: false },
			{ type: 'requestAlternateCanvas' },
			{ same: true, unavailable: true, disposed: true },
		]);
	});

	test('the home effect can grab a background handle without intercepting the composer', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?homeEffect&catalog&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await expect(page.getByRole('button', { name: '关闭飘雪', exact: true })).toBeVisible();
		const slot = page.locator('.ash-sessions-chat-slot.active');
		const form = slot.locator('form.ash-sessions-chat-input-card');
		const worker = page.workers().find(w => w.url().includes('extensionHostWorker'))!;
		await worker.evaluate(() => {
			// Advance the Worker's own clock until a draggable region appears.
			const frame = requestAnimationFrame;
			let time = performance.now();
			globalThis.requestAnimationFrame = callback => frame(() => callback(time += 250));
		});
		await expect(async () => {
			const rect = (await form.boundingBox())!;
			await page.mouse.move(rect.x + 50, rect.y - 4);
			await expect(slot).toHaveClass(/ash-mod-grab/, { timeout: 200 });
		}).toPass({ timeout: 5000 });
		await page.mouse.down();
		await expect(slot).toHaveClass(/ash-mod-grabbing/);
		const rect = (await form.boundingBox())!;
		await page.mouse.move(rect.x + 250, rect.y - 4, { steps: 16 });
		await page.mouse.up();
		await expect(slot).not.toHaveClass(/ash-mod-grabbing/);
		await form.locator('.ash-chat-input-editor .stanza-editor').click({ position: { x: 40, y: 10 } });
		const hints = await page.evaluateHandle(() => {
			const received: unknown[] = [];
			MessagePort.prototype.postMessage = new Proxy(MessagePort.prototype.postMessage, {
				apply(post, port, args) {
					if (args[0]?.type === 'inputActivity') received.push(args[0]);
					return Reflect.apply(post, port, args);
				},
			});
			return received;
		});
		await page.keyboard.insertText('test');
		await expect(form.locator('.view-lines')).toContainText('test');
		assert.deepEqual(await hints.jsonValue(), [{ type: 'inputActivity' }]);
	});

	test('interface colors preview, cancel, apply and restore through the card without a picker', async () => {
		const { page } = browser;
		const reply = await themeExample('interface');
		await page.goto('/sessions.html?scenes&multiHost&locale=en&themeReply=' + encodeURIComponent(reply));
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		const card = page.locator('.ash-theme-card');
		const root = page.locator('.ash-sessions-workbench-layout');
		const preview = card.getByRole('button', { name: 'Preview', exact: true });
		const background = '--ash-sessions-conversation-background';
		await expect(card.locator('.ash-theme-palette-sample')).toBeVisible();
		const menu = await menuColors('Accounts');
		await page.evaluate(() => document.documentElement.dataset.windowMaterial = 'sidebar-vibrancy');
		const original = await root.evaluate((el, key) => getComputedStyle(el).getPropertyValue(key), background);
		await preview.click();
		await expect(page.locator('.ash-scene-gallery')).toHaveCount(0);
		await expect(root).toHaveCSS(background, '#182230');
		await expect(root).toHaveCSS('--ash-sideBar-background', '#182230');
		await expect(root.locator('[data-window-material-sidebar]')).toHaveCSS('background-color', 'rgb(24, 34, 48)');
		await expect(page.getByRole('button', { name: 'Add context', exact: true })).toHaveCSS('color', 'rgb(220, 229, 239)');
		await card.getByRole('button', { name: 'Cancel', exact: true }).click();
		await expect(root).toHaveCSS(background, original);
		// Applying directly must work even after the preview has ended.
		await card.getByRole('button', { name: 'Apply', exact: true }).click();
		await expect(card.getByRole('button', { name: 'Applied' })).toBeDisabled();
		await expect(root).toHaveCSS(background, '#182230');
		assert.deepEqual(await menuColors('Accounts'), menu);
		await expect(page.locator('.ash-scene-gallery')).toHaveCount(0);
		await page.reload();
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await expect(root).toHaveCSS(background, '#182230');
		await enter('/theme');
		await expect(page.locator('.ash-scene-gallery').getByRole('button', { name: 'Midnight' })).toHaveAttribute('aria-pressed', 'true');
		await page.keyboard.press('Escape');
		await enter('/theme off');
		await expect(root).toHaveCSS(background, original);
	});

	test('the built-in creator reply previews one shared window layer, cancels, saves and restores', async () => {
		const { page } = browser;
		const reply = await themeExample();
		await page.goto('/sessions.html?scenes&multiHost&locale=en&themeReply=' + encodeURIComponent(reply));
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		const card = page.locator('.ash-theme-card');
		const open = card.getByRole('button', { name: 'Preview', exact: true });
		const background = page.locator('.ash-sessions-window > .ash-scene-backdrop');
		await expect(card.locator('.ash-theme-sky')).toBeVisible();
		await expect(background).toHaveCount(0);
		await open.click();
		await expect(card.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
		await expect(background.locator('.ash-theme-sky')).toBeVisible();
		await expect(page.locator('.ash-sessions-activity-host.top')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(page.locator('.ash-sessions-titlebar-frame')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(page.locator('[data-window-material-sidebar]')).toHaveCSS('background-color', /0\.58\)/);
		await expect(background).toHaveCSS('pointer-events', 'none');
		await page.keyboard.press('Escape');
		await expect(background).toHaveCount(0);
		await open.click();
		await expect(background).toBeVisible();
		// Switch workspaces while the confirmed global theme is still being saved.
		const settings = await page.evaluateHandle(() => window.ashSessionsIntegration.multiHost!.pauseNextUserSettingsRead());
		try {
			await card.getByRole('button', { name: 'Apply', exact: true }).click();
			await expect.poll(() => settings.evaluate(read => read.paused)).toBe(true);
			assert.equal(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.openLink('Host B', true)), true);
		} finally {
			await settings.evaluate(read => read.resume());
			await settings.dispose();
		}
		await expect(page.locator('.ash-sessions-chat-slot.ash-inherit-window-scene:visible')).toHaveCount(2);
		await expect(page.locator('.ash-notification-error')).toHaveCount(0);
		await expect(background).toHaveCount(1);
		await expect(page.locator('.ash-sessions-chat-slot > .ash-scene-backdrop')).toHaveCount(0);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect.poll(() => background.evaluate(node => node.getAnimations({ subtree: true }).every(animation => animation.playState === 'paused'))).toBe(true);
		await enter('/theme off');
		await expect(background).toHaveCount(0);
		await expect(page.locator('.ash-inherit-window-scene')).toHaveCount(0);
	});

	test('a Mod draft opens above the composer, previews on hover, applies with Enter and survives dismissal', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&multiHost&locale=en&themeReply=' + encodeURIComponent(await modExample()));
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		const background = page.locator('.ash-sessions-window > .ash-scene-backdrop');
		const card = page.locator('.ash-theme-card');
		await expect(card.locator('.ash-mod-source pre')).toContainText('tide-studies');
		await expect(background).toHaveCount(0);
		const open = card.getByRole('button', { name: 'Browse Animated Themes' });
		const strip = page.locator('.ash-scene-gallery');
		await enter('/theme');
		await expect(strip.getByRole('button', { name: 'Coral Lagoon' })).toBeVisible();
		await expect(strip.getByRole('button', { name: /Rolling Tide|Blue Hour/ })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await open.click();
		await expect(strip).toBeVisible();
		const input = await page.locator('.ash-sessions-chat-slot.active .ash-chat-input-container').boundingBox();
		const bounds = await strip.boundingBox();
		assert.ok(bounds && input && Math.abs(bounds.width - input.width) < 2 && Math.abs(bounds.x - input.x) < 2);
		assert.ok(input.y > bounds.y + bounds.height && input.y - bounds.y - bounds.height <= 12);
		await expect(strip.locator('.ash-scene-tile')).toHaveCount(3);
		await strip.getByRole('button', { name: 'Rolling Tide' }).hover();
		await expect(background.locator('.ash-theme-drawing path')).toHaveCount(2);
		await page.keyboard.press('ArrowRight');
		await expect(background).toHaveCount(0);
		await expect(page.locator('.ash-sessions-chat-slot.active > .ash-scene-backdrop .ash-theme-sky')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(background).toHaveCount(0);
		await open.click();
		await strip.getByRole('button', { name: 'Rolling Tide' }).hover();
		await page.keyboard.press('Enter');
		await expect(strip).toHaveCount(0);
		await expect(background.locator('.ash-theme-drawing path')).toHaveCount(2);
		await open.click();
		await strip.getByRole('button', { name: 'Blue Hour' }).hover();
		await expect(background).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(background.locator('.ash-theme-drawing path')).toHaveCount(2);
		await enter('/theme');
		await expect(strip.getByRole('button', { name: 'Rolling Tide' })).toHaveAttribute('aria-pressed', 'true');
		await expect(strip.getByRole('button', { name: 'Blue Hour' })).toHaveCount(0);
		await expect(strip.getByRole('button', { name: 'Coral Lagoon' })).toBeVisible();
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions), []);
	});

	test('the gallery previews, cancels, saves and restores a Mod default independently of scope', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&multiHost&locale=en&themeReply=' + encodeURIComponent(await modExample()));
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await expect(page.locator('.ash-theme-card')).toBeVisible();
		await page.getByRole('button', { name: 'Add all to themes' }).click();
		await expect(page.locator('.ash-theme-card').getByRole('button', { name: 'Added' })).toBeDisabled();
		const strip = page.locator('.ash-scene-gallery');
		const coverage = strip.getByRole('combobox', { name: 'Background coverage' });
		const tile = strip.getByRole('button', { name: 'Blue Hour' });
		const root = page.locator('.ash-sessions-window > .ash-scene-backdrop');
		const pane = page.locator('.ash-sessions-chat-slot.active > .ash-scene-backdrop');
		const chrome = () => page.locator('.ash-sessions-titlebar-frame, [data-window-material-sidebar]').evaluateAll(
			elements => elements.map(element => getComputedStyle(element).backgroundColor));
		const original = await chrome();
		await enter('/theme "Blue Hour"');
		await expect(pane).toBeVisible();
		await expect(root).toHaveCount(0);
		assert.deepEqual(await chrome(), original);
		await enter('/theme "Blue Hour" --coverage window');
		await expect(root).toBeVisible();
		await enter('/theme "Blue Hour" --coverage default');
		await expect(pane).toBeVisible();
		await expect(root).toHaveCount(0);
		await enter('/theme');
		await expect(coverage).toHaveText('Default');
		await coverage.click();
		await expect(page.getByRole('option', { name: /Default/ })).toContainText('Content only');
		await page.getByRole('option', { name: 'Full window', exact: true }).click();
		await expect(tile).toBeFocused();
		await expect(root).toBeVisible();
		await expect(pane).toHaveCount(0);
		assert.notDeepEqual(await chrome(), original);
		await page.keyboard.press('Escape');
		await expect(root).toHaveCount(0);
		await expect(pane).toBeVisible();
		await enter('/theme');
		await coverage.click();
		await page.getByRole('option', { name: 'Full window', exact: true }).click();
		await page.keyboard.press('Enter');
		await expect(strip).toHaveCount(0);
		await expect(root).toBeVisible();
		await enter('/theme');
		await expect(coverage).toHaveText('Full window');
		await expect(tile).toHaveAttribute('aria-pressed', 'true');
		await coverage.click();
		await page.getByRole('option', { name: /Default/ }).click();
		await tile.click();
		await expect(pane).toBeVisible();
		await expect(root).toHaveCount(0);
		assert.deepEqual(await chrome(), original);
	});

	test('the same scene can follow window and content preferences in separate projects', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&multiHost&sidebarGroups&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		const root = page.locator('.ash-sessions-window > .ash-scene-backdrop');
		const slots = page.locator('.ash-sessions-chat-slot:visible');
		await enter('/theme Windward --mode code --coverage window');
		await expect(root).toBeVisible();
		await enter('/theme Windward --project "Search project fixture"');
		await expect(root).toHaveCount(0);
		await expect(slots.locator('> .ash-scene-backdrop')).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.openLink('Host B', true));
		await expect(slots).toHaveCount(2);
		await expect(root).toBeVisible();
		await expect(slots.first().locator('> .ash-scene-backdrop')).toBeVisible();
		await expect(slots.last()).toHaveClass(/ash-inherit-window-scene/);
		await slots.first().locator('.ash-chat-input-editor .stanza-editor').getByRole('textbox').focus();
		await expect(root).toHaveCount(0);
		await expect(slots.locator('> .ash-scene-backdrop')).toHaveCount(2);
		await enter('/theme inherit --project "Search project fixture"');
		await expect(root).toBeVisible();
		await expect(slots.locator('> .ash-scene-backdrop')).toHaveCount(0);
		await expect(page.locator('.ash-sessions-chat-slot.ash-inherit-window-scene:visible')).toHaveCount(2);
	});

	test('chat Mods containing package assets or executable command declarations stay ordinary code', async () => {
		const { page } = browser;
		const draft = JSON.parse((await modExample()).split(/\r?\n/).slice(1, -1).join('\n'));
		delete draft.gallery;
		const reply = '```ash-mod\n{"id":"x","apiVersion":1,"scenes":[{"id":"a","label":"X","coverage":"content","still":"local.png"}]}\n```'
			+ '\n\n```ash-mod\n' + JSON.stringify({ ...draft, commands: ['run-draft'] }) + '\n```';
		await page.goto('/sessions.html?scenes&multiHost&locale=en&themeReply=' + encodeURIComponent(reply));
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await expect(page.locator('.ash-sessions-chat-slot.active .ash-chat-markdown-part')).toContainText('local.png');
		await expect(page.locator('.ash-sessions-chat-slot.active .ash-chat-markdown-part')).toContainText('run-draft');
		await expect(page.locator('.ash-theme-card')).toHaveCount(0);
	});

	test('incomplete and invalid theme fences remain ordinary code', async () => {
		const { page } = browser;
		const invalid = (await themeExample()).replace('"version":1', '"version":99');
		const reply = invalid + '\n\n' + (await themeExample()).slice(0, -3);
		await page.goto('/sessions.html?scenes&multiHost&locale=en&themeReply=' + encodeURIComponent(reply));
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await expect(page.locator('.ash-sessions-chat-slot.active .ash-chat-markdown-part')).toContainText('version');
		await expect(page.locator('.ash-theme-card')).toHaveCount(0);
		await enter('/theme');
		await expect(page.locator('.ash-scene-gallery')).toBeVisible();
		await expect(page.locator('.ash-scene-gallery').getByRole('button', { name: 'Petal Dusk' })).toHaveCount(0);
	});

	test('a theme spreads from the focused thumbnail with a soft edge and respects reduced motion', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await enter('/theme');
		await page.keyboard.press('End');
		const slot = page.locator('.ash-sessions-chat-slot.active');
		const effect = await page.waitForFunction(() => {
			const animation = document.getAnimations().find(a =>
				a.effect instanceof KeyframeEffect && a.effect.pseudoElement === '::view-transition-new(root)');
			const effect = animation?.effect;
			if (!animation || !(effect instanceof KeyframeEffect) || !effect.target) return;
			const tile = document.querySelector('.ash-scene-tile.is-preview .ash-theme-thumbnail')!.getBoundingClientRect();
			const area = effect.target.getBoundingClientRect();
			animation.currentTime = Number(effect.getTiming().duration) / 2;
			const style = getComputedStyle(effect.target, effect.pseudoElement);
			const [x, y] = style.getPropertyValue('--ash-scene-origin').split(' ').map(parseFloat);
			const radius = parseFloat(style.getPropertyValue('--ash-scene-radius'));
			const stops = style.maskImage.match(/[\d.]+%/g)?.map(parseFloat) ?? [];
			return {
				content: effect.target.matches('.ash-sessions-chat-slot.active'),
				fromThumbnail: Math.abs(area.left + x - tile.left - tile.width / 2) < 1 && Math.abs(area.top + y - tile.top - tile.height / 2) < 1,
				easesOut: radius > 50 && radius < 100,
				softEdge: style.maskImage.startsWith('radial-gradient(') && stops.at(-1)! > stops[0],
				radii: effect.getKeyframes().map(frame => frame['--ash-scene-radius']),
			};
		});
		assert.deepEqual(await effect.jsonValue(), { content: true, fromThumbnail: true, easesOut: true, softEdge: true, radii: ['0%', '100%'] });
		await page.keyboard.press('ArrowLeft');
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await page.keyboard.press('Home');
		await expect(slot.locator(':scope > .ash-scene-backdrop')).toHaveCount(0);
		await expect.poll(() => slot.evaluate(node => node.matches(':active-view-transition-type(ash-scene)'))).toBe(false);
	});

	test('preview, cancel, apply, reduce motion and remove the packaged scene', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const background = page.locator('.ash-sessions-chat-slot.active > .ash-scene-backdrop');
		const gallery = page.locator('.ash-scene-gallery');
		await expect(background).toHaveCount(0);
		await enter('/theme');
		await gallery.getByRole('button', { name: 'Coral Lagoon' }).hover();
		await expect(background).toBeVisible();
		await expect(page.locator('.ash-sessions-window > .ash-scene-backdrop')).toHaveCount(0);
		await expect(background.locator('.ash-scene-sprite')).toHaveCount(2);
		await page.keyboard.press('Escape');
		await expect(background).toHaveCount(0);
		await enter('/theme');
		await gallery.getByRole('button', { name: 'Coral Lagoon' }).click();
		await expect(background).toBeVisible();
		await expect.poll(() => background.evaluate(node => node.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length)).toBeGreaterThan(0);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect.poll(() => background.evaluate(node => node.getAnimations({ subtree: true }).every(a => a.playState === 'paused'))).toBe(true);
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.colorTheme', 'ash-high-contrast-dark'));
		await expect(background).toHaveCount(0);
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.colorTheme', 'ash-dark'));
		await expect(background).toBeVisible();
		await enter('/theme');
		await gallery.getByRole('button', { name: 'Ash Dark' }).click();
		await expect(background).toHaveCount(0);
	});

	async function openThemeExamples(change: (resources: Record<string, string>, pack: { manifestJson: string; }) => void) {
		const { page } = browser;
		await page.route(/\/fixture(?:-[^/]+)?\.json$/, async route => {
			const response = await route.fetch();
			const fixture = await response.json();
			const pack = fixture.catalog.extensions.find((item: { id: string; }) => item.id === 'ash.theme-examples');
			change(fixture.resources['ash.theme-examples'], pack);
			pack.manifestSha256 = 'sha256:' + createHash('sha256').update(pack.manifestJson).digest('hex');
			await route.fulfill({ response, json: fixture });
		});
		await page.goto('/sessions.html?scenes&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		return page.locator('.ash-sessions-chat-slot.active > .ash-scene-backdrop');
	}

	const savedBackground = () => browser.page.evaluate(() => window.ashSessionsIntegration.getConfiguration('sessions.conversationScene'));

	test('a packaged scene keeps its still when a motion resource is missing and a sprite has invalid frames', async () => {
		const { page } = browser;
		await page.emulateMedia({ reducedMotion: 'reduce' });
		const background = await openThemeExamples(resources => {
			delete resources['media/sunlight.png'];
			resources['media/coral.png'] = resources['media/shoals.png'];
		});
		await enter('/theme');
		const tile = page.getByRole('button', { name: 'Coral Lagoon' });
		await expect(tile.locator('.ash-scene-still')).toBeVisible();
		await tile.click();
		await expect(background.locator('.ash-scene-still')).toBeVisible();
		await expect.poll(savedBackground).toContain('/lagoon');
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await expect(background.locator('.ash-scene-drift, .ash-scene-sprite')).toHaveCount(0);
		await expect(background.locator('.ash-scene-still')).toBeVisible();
	});

	test('an invalid sprite does not discard the drift layer or another sprite from the same sheet', async () => {
		const background = await openThemeExamples((_resources, pack) => {
			const manifest = JSON.parse(pack.manifestJson);
			const lagoon = manifest.contributes.mods[0].scenes.find((scene: { id: string; }) => scene.id === 'lagoon');
			lagoon.sprites[0].frames = 2;
			pack.manifestJson = JSON.stringify(manifest);
		});
		await enter('/theme lagoon');
		await expect(background.locator('.ash-scene-drift')).toBeVisible();
		await expect(background.locator('.ash-scene-sprite')).toHaveCount(1);
		await expect(background.locator('.ash-scene-still')).toBeVisible();
	});

	test('an unreadable still preserves the active scene on preview, Enter, click and direct selection', async () => {
		const { page } = browser;
		const background = await openThemeExamples(resources => {
			// Keep valid bounds and the PNG terminator, but omit the image data. Only decode() can reject it.
			const png = Buffer.from(resources['media/shoals.png'], 'base64');
			const damaged = Buffer.concat([png.subarray(0, 33), png.subarray(-12)]);
			assert.equal(sceneImageSize(damaged), sceneImageSize(png));
			resources['media/shoals.png'] = damaged.toString('base64');
		});
		await enter('/theme Moonrise');
		const sky = background.locator('.ash-theme-sky');
		await expect(sky).toBeVisible();
		const original = await savedBackground();
		const gallery = page.locator('.ash-scene-gallery');
		const tile = gallery.getByRole('button', { name: 'Coral Lagoon' });
		const warning = page.locator('.ash-notification').filter({ hasText: 'Could not load Coral Lagoon' });
		for (const submit of ['Enter', 'click']) {
			await enter('/theme');
			await expect(tile).toContainText('Preview unavailable');
			await tile.hover();
			await expect(tile).toBeFocused();
			await expect(sky).toBeVisible();
			if (submit === 'Enter') await page.keyboard.press('Enter');
			else await tile.click();
			await expect(warning).toBeVisible();
			await expect(gallery).toBeVisible();
			await expect(sky).toBeVisible();
			assert.equal(await savedBackground(), original);
			await page.keyboard.press('Escape');
			await expect(gallery).toHaveCount(0);
			await warning.locator('[data-notification-close]').click();
			await expect(warning).toHaveCount(0);
		}
		await enter('/theme lagoon');
		await expect(warning).toBeVisible();
		await expect(sky).toBeVisible();
		assert.equal(await savedBackground(), original);
		await enter('/theme');
		await expect(gallery.getByRole('button', { name: 'Moonrise' })).toHaveAttribute('aria-pressed', 'true');
	});

	test('cancel releases a pending still and a failed confirmation can retry in the same gallery', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await enter('/theme Moonrise');
		const pane = page.locator('.ash-sessions-chat-slot.active > .ash-scene-backdrop');
		await expect(pane.locator('.ash-theme-sky')).toBeVisible();
		const original = await savedBackground();
		const gallery = page.locator('.ash-scene-gallery');
		const tile = gallery.getByRole('button', { name: 'Coral Lagoon' });
		for (const cancel of [true, false]) {
			await enter('/theme');
			// Let thumbnail decoding finish before pausing the full-size preview.
			await expect(tile.locator('.ash-scene-sprite')).toHaveCount(2);
			const pending = await page.evaluateHandle(() => {
				const decode = HTMLImageElement.prototype.decode;
				const revoke = URL.revokeObjectURL;
				let url: string | undefined;
				let released = false;
				let resume!: () => void;
				const paused = new Promise<void>(resolve => { resume = resolve; });
				HTMLImageElement.prototype.decode = async function () {
					if (!this.src.startsWith('blob:')) return decode.call(this);
					HTMLImageElement.prototype.decode = decode;
					url = this.src;
					await paused;
					throw new Error('Transient image decoding failure');
				};
				URL.revokeObjectURL = value => {
					if (value === url) released = true;
					revoke(value);
				};
				return {
					get started() { return !!url; },
					get released() { return released; },
					finish() { HTMLImageElement.prototype.decode = decode; URL.revokeObjectURL = revoke; resume(); },
				};
			});
			try {
				await tile.hover();
				await expect.poll(() => pending.evaluate(image => image.started)).toBe(true);
				await page.keyboard.press('Enter');
				await expect(pane.locator('.ash-theme-sky')).toBeVisible();
				if (cancel) {
					await page.keyboard.press('Escape');
					await expect(gallery).toHaveCount(0);
					assert.equal(await pending.evaluate(image => image.released), true);
				}
			} finally {
				await pending.evaluate(image => image.finish());
				await pending.dispose();
			}
			assert.equal(await savedBackground(), original);
		}
		await expect(page.locator('.ash-notification-message:visible').filter({ hasText: 'Could not load Coral Lagoon' })).toBeVisible();
		await expect(tile).toBeFocused();
		// Retrying without moving the pointer must use the same decoded still for validation and display.
		const retry = await page.evaluateHandle(() => {
			const decode = HTMLImageElement.prototype.decode;
			let stills = 0;
			HTMLImageElement.prototype.decode = async function () {
				await decode.call(this);
				if (this.naturalWidth === 960 && this.naturalHeight === 640) stills++;
			};
			return { get stills() { return stills; }, restore() { HTMLImageElement.prototype.decode = decode; } };
		});
		try {
			await page.keyboard.press('Enter');
			await expect(gallery).toHaveCount(0);
			await expect(pane.locator('.ash-scene-sprite')).toHaveCount(2);
			assert.equal(await retry.evaluate(result => result.stills), 1);
		} finally {
			await retry.evaluate(result => result.restore());
			await retry.dispose();
		}
		await expect.poll(savedBackground).toContain('/lagoon');
	});

	test('a named project overrides Code and follows focus without changing sibling projects', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&multiHost&sidebarGroups&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		const root = page.locator('.ash-sessions-window > .ash-scene-backdrop');
		const slots = page.locator('.ash-sessions-chat-slot:visible');
		await enter('/theme Moonrise code --coverage window');
		await expect(root.locator('.ash-theme-sky')).toBeVisible();
		await enter('/theme Coral Lagoon Search project fixture --coverage window');
		await expect(root.locator('.ash-scene-sprite')).toHaveCount(2);
		await expect(page.locator('.ash-scene-gallery')).toHaveCount(0);
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.openLink('Host B', true));
		await expect(slots).toHaveCount(2);
		await expect(root.locator('.ash-theme-sky')).toBeVisible();
		await expect(slots.first().locator('.ash-scene-sprite')).toHaveCount(2);
		await slots.first().locator('.ash-chat-input-editor .stanza-editor').getByRole('textbox').focus();
		await expect(root.locator('.ash-scene-sprite')).toHaveCount(2);
		await enter('/theme');
		const gallery = page.locator('.ash-scene-gallery');
		await expect(gallery.getByRole('combobox', { name: 'Apply to' })).toContainText('This project');
		await gallery.getByRole('button', { name: 'Inherit' }).click();
		await expect(root.locator('.ash-theme-sky')).toBeVisible();
		await expect(slots.locator('.ash-scene-sprite')).toHaveCount(0);
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions), []);
	});

	test('a project theme uses the requested mode for same-name projects and only offers the current project mode', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&multiHost&sidebarGroups&scopedProjects&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await enter('/theme Moonrise --project "Chat only" --mode code');
		await expect(page.locator('.ash-notification-message:visible').filter({ hasText: 'Project not found. Use an existing project name' })).toBeVisible();
		await enter('/theme Moonrise --project "Search project fixture" --mode code');
		await expect(page.locator('.ash-notification-message:visible').filter({ hasText: 'Theme preference saved for Search project fixture' })).toBeVisible();
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await expect(page.locator('.ash-sessions-chat-slot.active > .ash-scene-backdrop .ash-theme-sky')).toBeVisible();
		await enter('/theme');
		const scope = page.locator('.ash-scene-gallery').getByRole('combobox', { name: 'Apply to' });
		await expect(scope).toHaveText('This project · Code');
		await scope.click();
		await expect(page.getByRole('option', { name: 'This project · Code' })).toBeVisible();
		await expect(page.getByRole('option', { name: 'This project · Chat' })).toHaveCount(0);
	});

	test('a project-specific theme card cannot apply a Chat preference to a Code project', async () => {
		const { page } = browser;
		const reply = (await themeExample()).replace('"scope":"global"', '"scope":"project-chat"');
		await page.goto('/sessions.html?scenes&multiHost&sidebarGroups&scopedProjects&locale=en&themeReply=' + encodeURIComponent(reply));
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		const apply = page.locator('.ash-theme-card').getByRole('button', { name: 'Apply', exact: true });
		await apply.click();
		await expect(page.locator('.ash-notification-message:visible').filter({ hasText: 'Open a project in Chat' })).toBeVisible();
		await expect(apply).toBeEnabled();
		await expect(page.locator('.ash-sessions-window > .ash-scene-backdrop')).toHaveCount(0);
		await enter('/theme');
		const gallery = page.locator('.ash-scene-gallery');
		await expect(gallery).toBeVisible();
		await expect(gallery.getByRole('button', { name: 'Petal Dusk' })).toHaveCount(0);
	});

	test('the localized gallery overrides the built-in content default and can restore it', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await new QuickAccess(page).runCommand('sessions.browseConversationScenes');
		const gallery = page.locator('.ash-scene-gallery');
		const coverage = gallery.getByRole('combobox', { name: '背景覆盖范围' });
		await gallery.getByRole('button', { name: '珊瑚浅海' }).hover();
		await expect(coverage).toHaveText('默认');
		await expect(page.locator('.ash-sessions-chat-slot.active > .ash-scene-backdrop .ash-scene-sprite')).toHaveCount(2);
		await expect(page.locator('.ash-sessions-window > .ash-scene-backdrop')).toHaveCount(0);
		await coverage.click();
		await expect(page.getByRole('option', { name: /默认/ })).toContainText('仅主内容区');
		await page.getByRole('option', { name: '整个窗口', exact: true }).click();
		await gallery.getByRole('button', { name: '珊瑚浅海' }).click();
		await expect(gallery).toHaveCount(0);
		await expect(page.locator('.ash-sessions-window > .ash-scene-backdrop')).toBeVisible();
		await enter('/theme lagoon --coverage default');
		await expect(page.locator('.ash-sessions-window > .ash-scene-backdrop')).toHaveCount(0);
		await expect(page.locator('.ash-sessions-chat-slot.active > .ash-scene-backdrop .ash-scene-sprite')).toHaveCount(2);
	});

	test('a large theme gallery virtualizes columns and retains keyboard focus across distant jumps', async () => {
		const { page } = browser;
		await openThemeExamples((_resources, pack) => {
			const manifest = JSON.parse(pack.manifestJson);
			manifest.contributes.mods = Array.from({ length: 4 }, (_, group) => ({
				id: 'pack' + group, apiVersion: 1, scenes: Array.from({ length: 32 }, (_, index) => ({
					id: 'scene' + index, label: 'Theme ' + (group * 32 + index), coverage: 'content',
					art: { palette: ['#111111', '#222222', '#333333', '#444444'], effect: 'gradient', particles: 'none', speed: 'slow' },
				})),
			}));
			pack.manifestJson = JSON.stringify(manifest);
		});
		await new QuickAccess(page).runCommand('sessions.browseConversationScenes');
		const strip = page.locator('.ash-scene-gallery-grid');
		const tiles = strip.locator('.ash-scene-tile');
		await expect(strip).toBeVisible();
		await expect.poll(() => strip.evaluate(node => node.scrollWidth)).toBeGreaterThan(9000);
		const height = await strip.evaluate(node => node.clientHeight);
		assert.ok(await tiles.count() < 24);
		await page.keyboard.press('End');
		await expect(strip.locator('.is-preview')).toBeFocused();
		await expect(strip.locator('.is-preview')).toBeInViewport();
		await expect.poll(() => strip.evaluate(node => node.scrollLeft)).toBeGreaterThan(8000);
		assert.equal(await strip.evaluate(node => node.clientHeight), height);
		await page.keyboard.press('Home');
		await expect(strip.locator('.is-preview')).toBeFocused();
		await expect(strip.locator('.is-preview')).toBeInViewport();
		await expect.poll(() => strip.evaluate(node => node.scrollLeft)).toBeLessThan(20);
		assert.ok(await tiles.count() < 24);
		await page.keyboard.press('Escape');
	});

	test('the gallery scrolls by wheel, gesture and arrow and indicates only the available directions', async () => {
		const { page } = browser;
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await page.goto('/sessions.html?scenes&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await enter('/theme');
		const gallery = page.locator('.ash-scene-gallery');
		const viewport = gallery.locator('.ash-scene-gallery-grid');
		const left = gallery.getByRole('button', { name: 'Scroll left' });
		const right = gallery.getByRole('button', { name: 'Scroll right' });
		const row = await gallery.boundingBox();
		const composer = await page.locator('.ash-sessions-chat-slot.active .ash-chat-input-container').boundingBox();
		assert.ok(row && composer && row.x === composer.x && row.y + row.height < composer.y);
		await expect(viewport).toHaveCSS('mask-image', 'none');
		await expect(left).toBeHidden();
		await expect(right).toBeHidden();
		await page.setViewportSize({ width: 810, height: 720 });
		await expect(right).toBeVisible();
		await expect(left).toBeHidden();
		await expect(viewport).toHaveCSS('mask-image', /linear-gradient/);
		const thumbnail = await viewport.locator('.ash-theme-thumbnail').first().boundingBox();
		const arrow = await right.boundingBox();
		assert.ok(thumbnail && arrow && Math.abs(arrow.y + arrow.height / 2 - thumbnail.y - thumbnail.height / 2) < 1);
		await viewport.hover();
		await page.mouse.wheel(0, 100);
		await expect(left).toBeVisible();
		await expect(right).toBeVisible();
		await left.hover();
		await page.mouse.wheel(0, -500);
		await expect(left).toBeHidden();
		await viewport.hover();
		await page.mouse.wheel(1500, 0);
		await expect(right).toBeHidden();
		await expect(left).toBeVisible();
		await expect(viewport.locator('.ash-scene-tile').last()).toBeInViewport({ ratio: 1 });
		await left.click();
		await expect(right).toBeVisible();
		await right.press('Enter');
		await expect(right).toBeHidden();
		await expect(viewport.locator('.ash-scene-tile').first()).toHaveAttribute('aria-pressed', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.colorTheme', 'ash-high-contrast-dark'));
		await expect(viewport).toHaveCSS('mask-image', 'none');
		await expect(left).toBeVisible();
	});

	test('the gallery frames only the focused thumbnail and falls back to the label in high contrast', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await enter('/theme');
		const gallery = page.locator('.ash-scene-gallery');
		const tile = gallery.locator('.ash-scene-tile.is-preview');
		const thumbnail = tile.locator('.ash-theme-thumbnail');
		const cancel = gallery.getByRole('button', { name: 'Cancel' });
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(id => window.ashSessionsIntegration.updateConfiguration('workbench.colorTheme', id), theme);
			await page.keyboard.press('ArrowRight');
			await expect(tile).toBeFocused();
			const highContrast = theme.startsWith('ash-high-contrast');
			if (!highContrast) await expect(gallery.locator('.ash-scene-tile').first()).toHaveText(theme === 'ash-dark' ? 'Ash Dark' : 'Ash Light');
			await expect(thumbnail).toBeVisible({ visible: !highContrast });
			if (!highContrast) await expect(tile).toHaveCSS('outline-style', 'none');
			const target = highContrast ? tile : thumbnail;
			await expect(target).toHaveCSS('outline-style', 'solid');
			await expect(target).toHaveCSS('outline-width', '2px');
			const ring = await target.evaluate(node => getComputedStyle(node).outlineColor);
			await page.keyboard.press('Shift+Tab');
			await expect(cancel).toBeFocused();
			await expect(cancel).toHaveCSS('outline-color', ring);
			await expect(tile).toHaveCSS('outline-style', 'none');
			if (!highContrast) await expect(thumbnail).not.toHaveCSS('outline-color', ring);
			await page.keyboard.press('Tab');
			await expect(tile).toBeFocused();
		}
	});

	test('the gallery tracks the selected scene and a narrow composer', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await enter('/theme lagoon');
		const art = page.locator('.ash-sessions-chat-slot.active > .ash-scene-backdrop .ash-scene-sprite');
		await expect(art).toHaveCount(2);
		await new QuickAccess(page).runCommand('sessions.browseConversationScenes');
		const strip = page.locator('.ash-scene-gallery');
		await expect(strip.getByRole('button', { name: 'Coral Lagoon' })).toHaveAttribute('aria-pressed', 'true');
		const grid = strip.locator('.ash-scene-gallery-grid');
		await expect(grid.locator('.ash-scene-tile-label')).toHaveText([
			/^Ash (Light|Dark)$/, 'Lagoon', 'Windward', 'Polar Night', 'Blossom', 'Lanterns', 'Rain', 'Moonrise',
		]);
		await expect(grid.locator('[aria-pressed="true"] .ash-scene-tile-label')).toHaveCSS('text-align', 'center');
		const clippedNames = () => grid.locator('.ash-scene-tile-label').evaluateAll(labels =>
			labels.filter(label => label.scrollWidth > label.clientWidth || label.scrollHeight > label.clientHeight).map(label => label.textContent));
		assert.ok(await grid.evaluate(node => node.scrollWidth <= node.clientWidth));
		assert.deepEqual(await clippedNames(), []);
		await page.setViewportSize({ width: 660, height: 625 });
		await page.keyboard.press('End');
		await expect(strip.locator('.is-preview')).toBeInViewport();
		assert.deepEqual(await clippedNames(), []);
		await expect(strip.getByRole('combobox', { name: 'Background coverage' })).toBeInViewport();
		assert.ok(await strip.locator('.ash-scene-gallery-toolbar').evaluate(node => node.scrollWidth <= node.clientWidth));
		await expect(art).toHaveCount(0);
		const input = await page.locator('.ash-sessions-chat-slot.active .ash-chat-input-container').boundingBox();
		const bounds = await strip.boundingBox();
		assert.ok(input && bounds && input.width === bounds.width && input.x === bounds.x && bounds.y + bounds.height < input.y);
		await page.keyboard.press('Escape');
		await expect(art).toHaveCount(2);
	});

	test('Chat offers one native theme command and accepts it with Enter or mouse before a model is ready', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const field = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor').getByRole('textbox');
		const strip = page.locator('.ash-scene-gallery');
		await field.focus();
		await page.keyboard.type('/');
		const popup = page.locator('.stanza-editor-completion.visible');
		const labels = popup.locator('.stanza-editor-completion-label');
		const theme = popup.getByRole('option').filter({ has: page.getByText('theme', { exact: true }) });
		await expect(labels.filter({ hasText: /^(?:theme|custom-theme|scene)$/ })).toHaveText(['theme']);
		await expect(theme.locator('.ash-icon-symbol-color')).toBeVisible();
		await theme.click();
		const toolbar = strip.locator('.ash-scene-gallery-toolbar');
		await expect(toolbar.getByText('Theme', { exact: true })).toBeVisible();
		await expect(toolbar).not.toContainText(/\/theme|Esc Close/);
		await expect(strip.getByRole('button', { name: 'Coral Lagoon' })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(strip).toHaveCount(0);
		await field.focus();
		await page.keyboard.type('/theme');
		await expect(page.getByText('Browse Animated Themes', { exact: true })).toBeVisible();
		await page.keyboard.press('Enter');
		await expect(strip).toHaveAccessibleName('Theme');
		const scope = toolbar.getByRole('combobox', { name: 'Apply to' });
		for (const picker of [scope, toolbar.getByRole('combobox', { name: 'Background coverage' })]) {
			await expect(picker).toHaveCSS('border-color', 'rgba(0, 0, 0, 0)');
			await expect(picker).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		}
		await scope.hover();
		await expect(scope).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await scope.press('Enter');
		await expect(scope).toHaveAttribute('aria-expanded', 'true');
		await page.keyboard.press('Escape');
		await expect(scope).toBeFocused();
		await scope.click();
		await expect(page.getByRole('option', { name: 'This conversation' })).toHaveCount(0);
		await page.getByRole('option', { name: 'Chat', exact: true }).click();
		await strip.getByRole('button', { name: 'Coral Lagoon' }).click();
		await expect(page.locator('.ash-sessions-chat-slot.active > .ash-scene-backdrop .ash-scene-sprite')).toHaveCount(2);
	});

	async function openModWorkers() {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&modSlots&multiHost&sidebarGroups&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		return page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor').getByRole('textbox');
	}

	test('Mod actions retain keyboard focus by ID in a composer band and a named slot', async () => {
		const { page } = browser;
		await openModWorkers();
		for (const slot of ['abovePrompt', 'statusLine']) {
			await page.evaluate(name => window.ashSessionsIntegration.testMods!.show(name), slot);
			const view = page.locator(slot === 'abovePrompt' ? '.ash-scene-gallery' : '.ash-mod-slot');
			const second = view.getByRole('button', { name: 'Two' });
			await second.focus();
			for (const count of slot === 'abovePrompt' ? [1, 2] : [3, 4]) {
				await page.keyboard.press('Enter');
				await expect(view).toContainText('Count ' + count);
				await expect(second).toBeFocused();
			}
		}
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.testMods!.actions), ['two', 'two', 'two', 'two']);
	});

	test('a Mod can reorder, rename and remove focused actions without invoking a neighbor', async () => {
		const { page } = browser;
		await openModWorkers();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.show('abovePrompt'));
		const band = page.locator('.ash-scene-gallery');
		const second = band.getByRole('button', { name: 'Two' });
		await second.focus();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.setButtons([
			{ id: 'two', label: 'Keep going' }, { id: 'three', label: 'Three' },
		]));
		await page.keyboard.press('Enter');
		await expect(band.getByRole('button', { name: 'Keep going' })).toBeFocused();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.setButtons([{ id: 'three', label: 'Three' }]));
		await page.keyboard.press('Enter');
		await expect(band.getByRole('button', { name: 'Cancel' })).toBeFocused();
		await band.getByRole('button', { name: 'Three' }).click();
		await expect(band).toContainText('Count 3');
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.testMods!.actions), ['two', 'two', 'three']);
	});

	test('a delayed Mod action does not take focus back from the composer', async () => {
		const { page } = browser;
		const editor = await openModWorkers();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.show('abovePrompt'));
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.hold());
		const band = page.locator('.ash-scene-gallery');
		await band.getByRole('button', { name: 'Two' }).click();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.whenWaiting());
		await editor.focus();
		await expect(editor).toBeFocused();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.release());
		await expect(band).toContainText('Count 1');
		await expect(editor).toBeFocused();
	});

	test('a late foreground Mod command cannot replace a newer picker or reopen after dismissal', async () => {
		const { page } = browser;
		await openModWorkers();
		const commands = new QuickAccess(page);
		const gallery = page.locator('.ash-scene-gallery');
		for (const action of ['sessions.browseConversationScenes', 'sessions.dismissModViews']) {
			await page.evaluate(() => window.ashSessionsIntegration.testMods!.hold());
			const reply = page.evaluate(() => window.ashSessionsIntegration.testMods!.show('abovePrompt'));
			await page.evaluate(() => window.ashSessionsIntegration.testMods!.whenWaiting());
			await commands.runCommand(action);
			if (action === 'sessions.browseConversationScenes') await expect(gallery.locator('.ash-scene-tile').first()).toBeVisible();
			await page.evaluate(() => window.ashSessionsIntegration.testMods!.release());
			await reply;
			if (action === 'sessions.browseConversationScenes') {
				await expect(gallery.locator('.ash-scene-tile').first()).toBeVisible();
				await page.keyboard.press('Escape');
			}
			await expect(gallery).toHaveCount(0);
		}
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.testMods!.dismissed), ['first', 'first']);
	});

	test('dismissing a Mod gallery during project loading cancels the pending placement', async () => {
		const { page } = browser;
		await openModWorkers();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.hold('projects'));
		const reply = page.evaluate(() => window.ashSessionsIntegration.testMods!.show('scenes'));
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.whenWaiting());
		await new QuickAccess(page).runCommand('sessions.dismissModViews');
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.release());
		await reply;
		await expect(page.locator('.ash-scene-gallery')).toHaveCount(0);
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.testMods!.dismissed), ['first']);
	});

	test('different Mod owners can keep a status row, a toast and the theme picker open independently', async () => {
		const { page } = browser;
		await openModWorkers();
		const status = page.locator('[data-mod-slot="statusLine"]');
		const toast = page.locator('[data-mod-slot="toast"]');
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.show('statusLine'));
		await expect(status).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.show('toast', 'second'));
		await expect(toast).toBeVisible();
		await expect(status).toBeVisible();
		await enter('/theme');
		const gallery = page.locator('.ash-scene-gallery');
		await expect(gallery).toBeVisible();
		await expect(status).toBeVisible();
		await expect(toast).toBeVisible();
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.testMods!.dismissed), []);
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.unloadFirst());
		await expect(status).toHaveCount(0);
		await expect(toast).toBeVisible();
		await expect(gallery).toBeVisible();
		await page.keyboard.press('Escape');
		await new QuickAccess(page).runCommand('sessions.dismissModViews');
		await expect(toast).toHaveCount(0);
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.testMods!.dismissed), ['second']);
	});

	test('a new status row does not dismiss an open gallery or another owner’s row', async () => {
		const { page } = browser;
		await openModWorkers();
		await enter('/theme');
		const gallery = page.locator('.ash-scene-gallery');
		await expect(gallery).toBeVisible();
		for (const owner of ['first', 'second']) {
			await page.evaluate(name => window.ashSessionsIntegration.testMods!.show('statusLine', name), owner);
		}
		const rows = page.locator('[data-mod-slot="statusLine"]');
		await expect(rows).toHaveCount(2);
		await expect(gallery).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.unloadFirst());
		await expect(rows).toHaveCount(1);
		await expect(rows).toHaveAttribute('aria-label', 'Fixture · test.second');
		await expect(gallery).toBeVisible();
		await page.keyboard.press('Escape');
		await rows.getByRole('button', { name: 'Close Fixture' }).click();
		await expect(rows).toHaveCount(0);
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.testMods!.dismissed), ['second']);
	});

	test('one Mod keeps one view, with the theme picker always anchored above the prompt', async () => {
		const { page } = browser;
		const field = await openModWorkers();
		const show = async (slot: string) => {
			await page.evaluate(name => window.ashSessionsIntegration.testMods!.show(name), slot);
			await expect(page.locator(`[data-mod-slot="${slot}"]`)).toBeVisible();
			await expect(page.locator('.ash-mod-slot')).toHaveCount(1);
		};
		for (const slot of ['titlebar', 'sidebar', 'belowPrompt', 'statusLine', 'transcript', 'toast', 'underlay']) await show(slot);
		await expect(page.locator('.ash-mod-slot')).toHaveCSS('pointer-events', 'none');
		await show('host.inspector');
		await expect(page.locator('.test-mod-inspector .ash-mod-slot')).toBeVisible();
		await show('besidePrompt');
		await expect(page.locator('.test-mod-inspector')).toHaveCount(0);
		await expect(page.locator('.ash-chat-input-container > .ash-mod-slot')).toBeVisible();
		await show('pane');
		await expect(page.locator('.ash-sessions-chat-slot.active > .ash-mod-slot')).toBeVisible();
		await page.setViewportSize({ width: 670, height: 720 });
		await expect(page.locator('.ash-chat-input-part > .ash-mod-slot')).toBeVisible();
		await field.focus();
		await page.keyboard.insertText('/theme');
		await page.keyboard.press('Enter');
		await expect(page.locator('.ash-mod-slot')).toHaveCount(0);
		await expect(page.locator('.ash-scene-gallery')).toHaveCount(1);
		await expect(page.locator('.ash-scene-gallery .ash-scene-tile').first()).toBeVisible();
		await expect(page.locator('.ash-mod-slot')).toHaveCount(0);
		await expect(page.locator('.ash-scene-gallery')).toBeVisible();
		await page.keyboard.press('Escape');
		await show('statusLine');
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host B'));
		await expect(page.locator('.ash-mod-slot')).toHaveCount(0);
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions), []);
	});

	test('a personal card joins the library only on request and stays available after switching themes', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&multiHost&locale=en&themeReply=' + encodeURIComponent(await themeExample()));
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		const strip = page.locator('.ash-scene-gallery');
		const background = page.locator('.ash-sessions-window > .ash-scene-backdrop');
		await expect(page.locator('.ash-theme-card')).toBeVisible();
		await expect(background).toHaveCount(0);
		await enter('/theme');
		const personal = strip.getByRole('button', { name: 'Petal Dusk' });
		await expect(strip).toBeVisible();
		await expect(personal).toHaveCount(0);
		await page.keyboard.press('Escape');
		const card = page.locator('.ash-theme-card');
		await card.getByRole('button', { name: 'Add to themes' }).click();
		await expect(card.getByRole('button', { name: 'Added' })).toBeDisabled();
		await expect(background).toHaveCount(0);
		await enter('/theme');
		await expect(personal).toHaveCount(1);
		const tiles = strip.locator('.ash-scene-tile');
		await expect(tiles.nth(0)).toHaveAccessibleName(/^Ash (Light|Dark)$/);
		await expect(tiles.nth(1)).toHaveAccessibleName('Petal Dusk');
		await expect(tiles.nth(2)).toHaveAccessibleName('Coral Lagoon');
		await personal.hover();
		await expect(background.locator('.ash-theme-sky')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(background).toHaveCount(0);
		await enter('/theme Coral Lagoon');
		await expect(page.locator('.ash-sessions-chat-slot.active > .ash-scene-backdrop .ash-scene-sprite')).toHaveCount(2);
		await expect(background).toHaveCount(0);
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host B'));
		await enter('/theme Petal Dusk');
		await expect(strip).toHaveCount(0);
		await expect(background.locator('.ash-theme-sky')).toBeVisible();
		await enter('/theme');
		await expect(personal).toHaveAttribute('aria-pressed', 'true');
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions), []);
		await page.keyboard.press('Escape');
		await enter('/theme off');
		await expect(background).toHaveCount(0);
		await page.goto('/sessions.html?scenes&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await expect(page.locator('.ash-theme-card')).toHaveCount(0);
		await enter('/theme');
		await expect(personal).toHaveCount(1);
		await expect(strip.locator('.is-preview')).toHaveText(/^Ash (Light|Dark)$/);
		await expect(background).toHaveCount(0);
	});

	test('the picker renames personal themes in place, confirms deletion and does not import a deleted card again', async () => {
		const { page } = browser;
		const reply = await themeExample();
		const visit = async () => {
			await page.goto('/sessions.html?scenes&multiHost&sidebarGroups&locale=en&themeReply=' + encodeURIComponent(reply));
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
			await expect(page.locator('.ash-theme-card')).toBeVisible();
		};
		await visit();
		await page.locator('.ash-theme-card').getByRole('button', { name: 'Add to themes' }).click();
		const strip = page.locator('.ash-scene-gallery');
		const root = page.locator('.ash-sessions-window > .ash-scene-backdrop');
		const original = strip.getByRole('button', { name: 'Petal Dusk', exact: true });
		const longName = 'My Night Under the Northern Lights';
		const renamed = strip.getByRole('button', { name: longName, exact: true });
		const dialog = page.locator('dialog:modal');
		await enter('/theme Petal Dusk');
		await expect(root).toBeVisible();
		await enter('/theme');
		await expect(original).toHaveAttribute('aria-pressed', 'true');
		await strip.getByRole('button', { name: 'Coral Lagoon' }).click({ button: 'right' });
		await expect(page.getByRole('menuitem', { name: 'Rename' })).toHaveCount(0);
		await original.click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Rename' }).click();
		await expect(dialog.getByRole('textbox')).toHaveValue('Petal Dusk');
		await dialog.getByRole('textbox').fill('Coral Lagoon');
		await dialog.getByRole('button', { name: 'Rename' }).click();
		await expect(dialog).toContainText('already in use');
		await dialog.getByRole('textbox').fill(longName);
		await dialog.getByRole('button', { name: 'Rename' }).click();
		await expect(renamed).toHaveAttribute('aria-pressed', 'true');
		await renamed.hover();
		await expect(page.locator('.ash-hover-compact')).toContainText(longName);
		await page.mouse.move(10, 10);
		const label = renamed.locator('.ash-scene-tile-label');
		await expect(label).toHaveCSS('text-overflow', 'ellipsis');
		await expect(label).toHaveCSS('white-space', 'nowrap');
		assert.ok(await label.evaluate(node => node.scrollWidth > node.clientWidth));
		assert.equal(await label.evaluate(node => node.clientWidth), await renamed.locator('.ash-theme-thumbnail').evaluate(node => node.clientWidth));
		await expect(renamed).toBeFocused();
		await expect(page.locator('.ash-theme-card strong')).toHaveText(longName);
		await page.keyboard.press('Escape');
		await enter(`/theme "${longName}" --project "Search project fixture" --mode code --coverage content`);
		await enter('/theme');
		await expect(strip.getByRole('combobox', { name: 'Apply to' })).toContainText('This project · Code');
		await expect(strip.getByRole('combobox', { name: 'Background coverage' })).toHaveText('Content only');
		await expect(renamed).toHaveAttribute('aria-pressed', 'true');
		await renamed.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Delete' }).click();
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(renamed).toBeFocused();
		await renamed.click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Delete' }).click();
		await dialog.getByRole('button', { name: 'Delete' }).click();
		await expect(renamed).toHaveCount(0);
		await expect(strip.getByRole('button', { name: 'Inherit' })).toBeFocused();
		await expect(strip.getByRole('combobox', { name: 'Background coverage' })).toBeDisabled();
		await page.keyboard.press('Escape');
		await expect(root).toHaveCount(0);
		await visit();
		await enter('/theme');
		await expect(strip).toBeVisible();
		await expect(original).toHaveCount(0);
		await expect(renamed).toHaveCount(0);
		await page.keyboard.press('Escape');
		await page.locator('.ash-theme-card').getByRole('button', { name: 'Preview', exact: true }).click();
		await expect(strip).toHaveCount(0);
		await page.locator('.ash-theme-card').getByRole('button', { name: 'Apply', exact: true }).click();
		// The preview is already visible while the profile write is still pending.
		await expect(page.locator('.ash-theme-card').getByRole('button', { name: 'Added' })).toBeDisabled();
		await expect(root).toBeVisible();
		await enter('/theme');
		await expect(original).toHaveAttribute('aria-pressed', 'true');
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions), []);
	});

	test('direct selection switches between Chat and Code with a global fallback and no model request', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&multiHost&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const background = page.locator('.ash-sessions-chat-slot.active > .ash-scene-backdrop');
		const modes = page.locator('.ash-window-mode-control');
		await enter('/theme lagoon');
		await expect(background.locator('.ash-scene-sprite')).toHaveCount(2);
		await enter('/theme Moonrise code');
		await modes.getByRole('button', { name: 'Code', exact: true }).click();
		await expect(background.locator('.ash-theme-sky')).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await enter('/theme off chat');
		await modes.getByRole('button', { name: 'Ash', exact: true }).click();
		await expect(background).toHaveCount(0);
		await enter('/theme inherit chat');
		await expect(background.locator('.ash-scene-sprite')).toHaveCount(2);
		await expect(page.locator('.ash-scene-gallery')).toHaveCount(0);
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions), []);
	});

	test('spaces suggest the next live theme parameter and accepting choices stays local until submission', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&multiHost&sidebarGroups&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		const input = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor');
		const option = (name: string) => page.getByRole('option').getByText(name, { exact: true });
		const root = page.locator('.ash-sessions-window > .ash-scene-backdrop');
		await input.getByRole('textbox').focus();
		await page.keyboard.type('/theme ');
		await expect(option('Coral Lagoon')).toBeVisible();
		await page.keyboard.press('Enter');
		await expect(input.locator('.view-line')).toContainText('/theme "Coral Lagoon"');
		await expect(option('Search project fixture')).toBeVisible();
		await page.keyboard.type('--mo');
		await expect(option('--mode')).toBeVisible();
		await page.keyboard.press('Enter');
		await option('code').click();
		await expect(option('--project')).toBeVisible();
		await expect(option('--mode')).toHaveCount(0);
		await option('--project').click();
		await option('Search project fixture').click();
		await expect(input.locator('.view-line')).toContainText('/theme "Coral Lagoon" --mode code --project "Search project fixture"');
		await option('--coverage').click();
		await option('window').click();
		await expect(input.locator('.view-line')).toContainText('--coverage window');
		await expect(root).toHaveCount(0);
		await page.keyboard.press('Enter');
		await expect(root.locator('.ash-scene-sprite')).toHaveCount(2);
		await expect(page.locator('.ash-scene-gallery')).toHaveCount(0);
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions), []);
	});

	test('the native picker works without a theme extension', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await enter('/theme');
		const strip = page.locator('.ash-scene-gallery');
		await expect(strip).toHaveAccessibleName('Theme');
		await expect(strip.getByRole('button', { name: /^Ash (Light|Dark)$/ })).toBeVisible();
		await expect(strip.getByRole('button', { name: 'Coral Lagoon' })).toHaveCount(0);
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions), []);
	});
});
