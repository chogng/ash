import { chromium } from '@playwright/test';
import { build, preview } from 'vite';
import { access, copyFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { rendererDependencyAliases } from '../../build/desktop/vite/rendererDependencies.ts';

const root = import.meta.dirname;
const outDir = resolve(root, '../../.build/component-fixtures/site');
const serve = process.argv.includes('--serve');
if (!serve) {
	await build({
		configFile: false, root, base: './', publicDir: false,
		define: { __ASH_WEB_APP_SERVER__: 'false' },
		resolve: { alias: rendererDependencyAliases },
		css: { postcss: { plugins: [] } },
		build: {
			target: 'esnext', outDir, emptyOutDir: true,
			rolldownOptions: { input: ['componentExplorer.html', 'componentFixture.html'].map(page => resolve(root, page)) },
		},
	});
	await copyFile(resolve(outDir, 'componentExplorer.html'), resolve(outDir, 'index.html'));
}

const server = await preview({
	configFile: false, root, publicDir: false, build: { outDir },
	preview: { host: '127.0.0.1', port: serve ? 4173 : 0 },
});
if (serve) {
	server.printUrls();
} else {
	try {
		const browser = await chromium.launch({ channel: 'chromium' });
		try {
			const page = await browser.newPage();
			const errors: Error[] = [];
			page.on('pageerror', error => errors.push(error));
			await page.goto(server.resolvedUrls!.local[0]);
			const preview = page.frameLocator('#preview');
			const button = preview.getByRole('button', { name: 'New session' });
			await button.waitFor();
			if (!await button.evaluate(element => getComputedStyle(element).fontFamily.includes('Ash Sans'))) {
				throw new Error('The Agent Window preview did not load its default interface font');
			}
			const catalog = await page.evaluate(() => window.componentExplorer.catalog);
			if (errors.length) throw new AggregateError(errors, 'The static explorer failed to initialize');
			for (const file of new Set(catalog.flatMap(entry => [entry.exampleSource, entry.source]))) {
				if (file) await access(resolve(root, '../..', file));
			}
			await writeFile(resolve(outDir, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
			console.log(`Built ${catalog.length} themed fixtures in ${outDir}`);
		} finally { await browser.close(); }
	} finally { await server.close(); }
}
