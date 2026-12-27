import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { format } from '../../format.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { artworkDirectories, opticalArtwork } from './artwork.ts';
import { checkIcons, generateIcons, type IconOutputs } from './generate.ts';

const addSvg = '<svg width="16" height="16" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg"><path stroke="black" d="M2.5 8h11M8 2.5v11"/></svg>\n';

const agentSvg = '<svg width="20" height="20" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg"><path stroke="black" d="M4 10h12M10 4v12"/></svg>\n';

function outputs(root: string): IconOutputs {
	return {
		manifestFile: join(root, 'icons/manifest.json'),
		typescriptFile: join(root, 'generated/lxiconsLibrary.ts'),
	};
}

async function createSources(root: string): Promise<void> {
	await Promise.all(artworkDirectories.map(directory => mkdir(join(root, directory), { recursive: true })));
}

async function writePair(root: string, file: string, svg: string): Promise<void> {
	await writeFile(join(root, 'ide', file), svg);
	await writeFile(join(root, 'agent-window', file), agentSvg);
}

/** Models the resource toolchain publishing a font and its matching source fingerprints. */
async function prepareFont(sourceDirectory: string, codepoints: Record<string, string>, color: Record<string, string> = {}): Promise<void> {
	await generateIcons({ sourceDirectory, outputs: { manifestFile: join(sourceDirectory, 'manifest.json') } });
	const sources: Record<string, Record<string, string>> = {};
	for (const directory of artworkDirectories) {
		const hashes: Record<string, string> = {};
		for (const file of await readdir(join(sourceDirectory, directory))) {
			if (!file.endsWith('.svg')) continue;
			hashes[file.slice(0, -4)] = createHash('sha256')
				.update((await readFile(join(sourceDirectory, directory, file), 'utf8')).trim())
				.digest('hex');
		}
		sources[directory] = hashes;
	}
	await mkdir(join(sourceDirectory, 'font'), { recursive: true });
	await writeFile(join(sourceDirectory, 'font/manifest.json'), JSON.stringify({ codepoints, color, sources }));
}

test('screenshot icon sources resolve relative to the component manifest', async () => {
	const root = join(import.meta.dirname, '../../../src/ash/workbench/contrib/screenshotTool/browser/media');
	const { glyphs } = JSON.parse(await readFile(join(root, 'icons.json'), 'utf8'));
	assert.ok(glyphs.length > 0);
	for (const { id, source } of glyphs) {
		assert.match(await readFile(join(root, source), 'utf8'), /<svg\b/, `${id}: expected SVG artwork at ${source}`);
	}
});

test('the resource catalog tracks SVG changes and canonicalizes artwork without a font build', async t => {
	const root = await mkdtemp(join(tmpdir(), 'ash-product-icons-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const sourceDirectory = join(root, 'icons');
	const catalog = { manifestFile: join(sourceDirectory, 'manifest.json') };
	await createSources(sourceDirectory);
	await writePair(sourceDirectory, 'add.svg', addSvg);
	const report = await generateIcons({ sourceDirectory, outputs: catalog });
	assert.equal(report.sourceChanged, true);
	assert.doesNotMatch(await readFile(join(sourceDirectory, 'ide/add.svg'), 'utf8'), /\b(?:width|height)="16"/);
	assert.equal((await checkIcons({ sourceDirectory, outputs: catalog })).count, 1);
	await writePair(sourceDirectory, 'close.svg', addSvg.replace('black', 'red'));
	await generateIcons({ sourceDirectory, outputs: catalog });
	assert.deepEqual(
		JSON.parse(await readFile(catalog.manifestFile, 'utf8')).icons.map(({ id, rendering }: { id: string; rendering: string; }) => ({ id, rendering })),
		[
			{ id: 'add', rendering: 'symbolic' },
			{ id: 'close', rendering: 'multicolor' },
		],
	);
	await unlink(join(sourceDirectory, 'agent-window/close.svg'));
	await generateIcons({ sourceDirectory, outputs: catalog });
	assert.deepEqual(JSON.parse(await readFile(catalog.manifestFile, 'utf8')).icons[1].files, { 16: 'ide/close.svg' });
	await unlink(join(sourceDirectory, 'ide/close.svg'));
	assert.equal((await generateIcons({ sourceDirectory, outputs: catalog })).count, 1);
});

test('the runtime library registers stable codepoints for both monochrome and color glyphs', async t => {
	const root = await mkdtemp(join(tmpdir(), 'ash-product-icons-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const sourceDirectory = join(root, 'icons');
	await createSources(sourceDirectory);
	await writePair(sourceDirectory, 'add.svg', addSvg);
	await writePair(sourceDirectory, 'export.svg', addSvg);
	await writePair(sourceDirectory, 'close.svg', addSvg.replace('black', 'red'));
	await prepareFont(sourceDirectory, { add: 'E004', export: 'E010', close: 'E020' }, { close: 'Fixed color' });
	const generatedOutputs = outputs(root);
	await generateIcons({ sourceDirectory, outputs: generatedOutputs });
	const generated = await readFile(generatedOutputs.typescriptFile!, 'utf8');
	assert.match(generated, /add: registerLxicon\("add", 0xe004\)/);
	assert.match(generated, /export: registerLxicon\("export", 0xe010\)/);
	assert.match(generated, /close: registerLxicon\("close", 0xe020\)/);
	assert.equal(format(generatedOutputs.typescriptFile!, generated), generated);
	assert.doesNotMatch(generated, /<svg|fallback|artwork|createProductIconLibrary|\.svg/);
	assert.equal((await generateIcons({ sourceDirectory, outputs: generatedOutputs })).outputChanged, false);
	await writeFile(generatedOutputs.typescriptFile!, 'stale');
	await assert.rejects(checkIcons({ sourceDirectory, outputs: generatedOutputs }), /require generation: typescript/);
	assert.equal(await readFile(generatedOutputs.typescriptFile!, 'utf8'), 'stale');
});

test('runtime generation rejects missing or stale font inputs instead of emitting an SVG catalog', async t => {
	const root = await mkdtemp(join(tmpdir(), 'ash-product-icons-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const sourceDirectory = join(root, 'icons');
	await createSources(sourceDirectory);
	await writePair(sourceDirectory, 'add.svg', addSvg);
	const options = { sourceDirectory, outputs: outputs(root), sourceHandling: 'ignore' as const };
	await assert.rejects(generateIcons(options), { code: 'ENOENT' });
	await prepareFont(sourceDirectory, {});
	await assert.rejects(generateIcons(options), /Missing icon font codepoint: add/);
	await prepareFont(sourceDirectory, { add: 'E004' });
	await writeFile(join(sourceDirectory, 'agent-window/add.svg'), agentSvg.replace('M4', 'M5'));
	await assert.rejects(generateIcons(options), /Icon font is stale for 'add' at 20px/);
	await assert.rejects(readFile(options.outputs.typescriptFile!), { code: 'ENOENT' });
});

for (const { directory, size } of opticalArtwork) {
	test(`${size}px artwork reuses the Agent glyph and participates in font freshness checks`, async t => {
		const root = await mkdtemp(join(tmpdir(), 'ash-product-icons-'));
		t.after(() => rm(root, { recursive: true, force: true }));
		const sourceDirectory = join(root, 'icons');
		const options = { sourceDirectory, outputs: outputs(root) };
		await createSources(sourceDirectory);
		await writePair(sourceDirectory, 'add.svg', addSvg);
		const path = join(sourceDirectory, directory, 'add.svg');
		await writeFile(path, agentSvg);
		await assert.rejects(generateIcons(options), new RegExp(`viewBox="0 0 ${size} ${size}"`));
		const svg = agentSvg.replaceAll('20', String(size));
		await writeFile(path, svg);
		await prepareFont(sourceDirectory, { add: 'E004' });
		assert.equal((await generateIcons(options)).count, 1);
		await writeFile(path, svg.replace('M4', 'M5'));
		await assert.rejects(generateIcons(options), new RegExp(`stale for 'add' at ${size}px`));
		await unlink(join(sourceDirectory, 'agent-window/add.svg'));
		await writePair(sourceDirectory, 'close.svg', addSvg);
		await assert.rejects(generateIcons(options), new RegExp(`Missing 20px source for ${directory}/add.svg`));
	});
}

test('product icon generation rejects linked or active SVG content', async t => {
	const root = await mkdtemp(join(tmpdir(), 'ash-product-icons-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	await createSources(root);
	await writePair(root, 'linked.svg', '<svg viewBox="0 0 16 16"><a href="https://example.test"><path d="M0 0h1v1z"/></a></svg>');
	await assert.rejects(generateIcons({ sourceDirectory: root, outputs: { manifestFile: join(root, 'manifest.json') } }), /unsupported active or external content/);
});

test('Agent Window artwork requires native coordinates and can omit IDE-only glyphs', async t => {
	const root = await mkdtemp(join(tmpdir(), 'ash-product-icons-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	await createSources(root);
	const options = { sourceDirectory: root, outputs: outputs(root) };
	await writePair(root, 'add.svg', addSvg);
	await writePair(root, 'close.svg', addSvg);
	for (const svg of [addSvg, addSvg.replace('0 0 16 16', '-1 -1 18 18'), agentSvg.replace('<path', '<path transform="scale(1.25)"')]) {
		await writeFile(join(root, 'agent-window/add.svg'), svg);
		await assert.rejects(generateIcons(options), /must be drawn directly/);
	}
	await writePair(root, 'add.svg', addSvg);
	const points = { add: 'E001', close: 'E002' };
	await prepareFont(root, points);
	await unlink(join(root, 'agent-window/add.svg'));
	await assert.rejects(generateIcons(options), /stale at 20px/);
	await unlink(join(root, 'ide/close.svg'));
	await prepareFont(root, points);
	assert.equal((await generateIcons(options)).count, 2);
	const generated = await readFile(options.outputs.typescriptFile!, 'utf8');
	assert.match(generated, /\[0xe001, 16\]/);
	assert.match(generated, /\[0xe002, 20\]/);
	assert.deepEqual(JSON.parse(await readFile(options.outputs.manifestFile!, 'utf8')).icons[1].files, { 20: 'agent-window/close.svg' });
});

test('fixed Agent Window marks retain precision and still require valid artwork', async t => {
	const root = await mkdtemp(join(tmpdir(), 'ash-product-icons-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	await createSources(root);
	await mkdir(join(root, 'font'));
	await writeFile(join(root, 'font/sessions.json'), JSON.stringify({ fixedBrands: ['mark'] }));
	await writePair(root, 'mark.svg', addSvg);
	const mark = join(root, 'agent-window/mark.svg');
	const source = agentSvg.replace('M4 10', 'M4.1234567 10');
	await writeFile(mark, source);
	const options = { sourceDirectory: root, outputs: { manifestFile: join(root, 'manifest.json') } };
	await generateIcons(options);
	assert.equal(await readFile(mark, 'utf8'), source);
	await writeFile(mark, source.replace('<path', '<path onclick="external()"'));
	await assert.rejects(generateIcons(options), /unsupported active or external content/);
});
