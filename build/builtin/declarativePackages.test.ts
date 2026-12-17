import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { buildDeclarativePackage } from './declarativePackages.ts';
import { readExtensionUiTargets } from './extensionManifest.ts';

for (const [name, kind] of [['keymap-sublime', 'editor'], ['remote-workspace', 'language']]) {
	test(`${name} produces a code-free registry submission and preserves localized contributions`, async () => {
		const directory = await mkdtemp(resolve(tmpdir(), 'ash-declarative-'));
		try {
			const output = resolve(directory, 'submission');
			await assert.rejects(buildDeclarativePackage(directory, output), /outside its source directory/);
			await buildDeclarativePackage(resolve(import.meta.dirname, '../../extensions', name!), output);
			const plugin = JSON.parse(await readFile(resolve(output, 'package/plugin.json'), 'utf8'));
			const catalog = plugin.extensions['io.github.chogng.extensions'];
			assert.equal(plugin.$schema, 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json');
			assert.equal(catalog.packageType, 'plugin');
			assert.equal(plugin.author.name, 'Ash');
			assert.ok(plugin.displayName && !('displayName' in catalog));
			assert.equal(typeof catalog.overview, 'string');
			assert.ok(!('license' in catalog));
			assert.deepEqual(catalog.uiTargets, ['ide']);
			assert.equal([catalog.publisher, plugin.name].join('/'), `ash/${name}`);
			assert.deepEqual(catalog.capabilities, [{ kind: 'asset', id: `${kind}-resources`, path: kind }]);
			const manifest = JSON.parse(await readFile(resolve(output, 'package', kind!, 'package.json'), 'utf8'));
			assert.equal(manifest.ashDistribution, 'marketplace');
			assert.ok(manifest.contributes);
			assert.ok(!manifest.main && !manifest.browser && !manifest.ashRuntime);
			assert.ok(JSON.parse(await readFile(resolve(output, 'package', kind!, 'package.nls.zh-CN.json'), 'utf8')).displayName);
			await assert.rejects(buildDeclarativePackage(resolve(import.meta.dirname, '../../extensions', name!), output), /Refusing to replace/);
		} finally { await rm(directory, { recursive: true, force: true }); }
	});
}

test('A Zig registry submission includes its declared parser and queries under the recorded license', async () => {
	const directory = await mkdtemp(resolve(tmpdir(), 'ash-zig-'));
	try {
		const source = resolve(import.meta.dirname, '../../language-extensions/zig/extension');
		const output = resolve(directory, 'submission');
		await buildDeclarativePackage(source, output);
		const plugin = JSON.parse(await readFile(resolve(output, 'package/plugin.json'), 'utf8'));
		const catalog = plugin.extensions['io.github.chogng.extensions'];
		assert.equal(plugin.$schema, 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json');
		assert.deepEqual([[catalog.publisher, plugin.name].join('/'), catalog.packageType, plugin.author.name], ['ash/zig', 'plugin', 'Ash']);
		const payload = resolve(output, 'package/language');
		const manifest = JSON.parse(await readFile(resolve(payload, 'package.json'), 'utf8'));
		const { wasm, highlights, tags, folds } = manifest.contributes.treeSitter[0];
		for (const resource of [wasm, highlights, tags, folds]) {
			assert.deepEqual(await readFile(resolve(payload, resource)), await readFile(resolve(source, resource)));
		}
		assert.deepEqual(await readFile(resolve(output, 'package/LICENSE')), await readFile(resolve(source, 'LICENSE')));
	} finally { await rm(directory, { recursive: true, force: true }); }
});

test('A declarative submission rejects executable entry points', async () => {
	const directory = await mkdtemp(resolve(tmpdir(), 'ash-declarative-'));
	try {
		await mkdir(resolve(directory, 'source'));
		await writeFile(resolve(directory, 'source/package.json'), JSON.stringify({ name: 'unsafe', publisher: 'ash', version: '1.0.0', contributes: {}, browser: './main.js' }));
		await assert.rejects(buildDeclarativePackage(resolve(directory, 'source'), resolve(directory, 'output')), /without runtime code/);
	} finally { await rm(directory, { recursive: true, force: true }); }
});

test('UI target declarations are preserved rather than inferred from technical package types', () => {
	assert.equal(readExtensionUiTargets(undefined), undefined);
	for (const targets of [['ide'], ['agents'], ['ide', 'agents']]) { assert.deepEqual(readExtensionUiTargets(targets), targets); }
	for (const invalid of [null, [], ['ide', 'ide'], ['web'], ['ide', 'agents', 'ide'], 'agents']) { assert.throws(() => readExtensionUiTargets(invalid), /ashUiTargets/u); }
});
