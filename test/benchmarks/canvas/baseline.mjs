import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import { build } from 'esbuild';

// Load the actual P0 implementation from Git. No copy of the retired engine ships with Ash.
export const baseline = '76055a54a0581d218ac8bfe3e7fe93ba656ed22f';

export async function bundleBaseline() {
	const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
	const files = new Set(git('ls-tree', '-r', '--name-only', baseline, 'src').split('\n'));
	const root = 'src/ash/sessions/contrib/canvasEditor';
	const bundle = await build({
		tsconfigRaw: { compilerOptions: { experimentalDecorators: true } },
		stdin: {
			contents: [
				"export { DocumentCommands } from './common/commands/documentCommands.js';",
				"export { CanvasModel } from './common/model/canvasModel.js';",
				"export { parseCanvasDocument } from './common/model/canvasDocument.js';",
				"export { measureCanvasText, clearCanvasTextMeasurements } from './browser/rendering/canvasTextRendering.js';",
				"export { ExistingDocument } from './test/common/existingDocument.js';",
				"export { hitTestCanvasShapes } from './common/model/hitTest.js';",
				"export { getCanvasShapeEntries, canvasParentDelta } from './common/model/canvasShapes.js';",
			].join('\n'),
		},
		plugins: [{
			name: 'p0',
			setup(plugin) {
				plugin.onResolve({ filter: /^\./ }, ({ importer, path }) => {
					const dir = importer === '<stdin>' ? root : posix.dirname(importer);
					const source = posix.join(dir, path).replace(/\.js$/, '.ts');
					if (!files.has(source)) throw new Error('Missing P0 file ' + source);
					return { path: source, namespace: 'p0' };
				});
				plugin.onLoad({ filter: /.*/, namespace: 'p0' }, ({ path }) => ({
					contents: git('show', baseline + ':' + path), loader: 'ts', resolveDir: process.cwd(),
				}));
			},
		}],
		bundle: true, format: 'esm', platform: 'browser', write: false,
	});
	return bundle.outputFiles[0].text;
}
