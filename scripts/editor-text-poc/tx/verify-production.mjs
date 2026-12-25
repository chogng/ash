import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
const tmp = process.env.POC,
	root = resolve('../../..');
const tests = ['', 'History', 'LargeFile', 'Search', 'Storage', 'Sync'].map((s) => 'editor/test/common/textModel' + s);
tests.push(
	'editor/test/common/model/pieceTreeTextBuffer/pieceTreeTextBuffer',
	'editor/test/common/model/textModelText',
	'workbench/services/textmodelResolver/test/common/retainedModelUndoRedoHistory',
);
const base = {
	bundle: true,
	platform: 'node',
	format: 'cjs',
	target: 'node24',
	tsconfig: root + '/tsconfig.base.json',
	loader: { '.ttf': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl', '.png': 'dataurl' },
};
const bindings = root + '/.build/text/web/ash_text';
const init = `const {initSync,Store}=require('${bindings}.js');initSync({module:require('node:fs').readFileSync('${bindings}_bg.wasm')});`;
await build({ ...base, entryPoints: [root + '/src/ash/editor/common/model/textModel.ts'], outfile: tmp + '/ash.cjs' });
writeFileSync(
	tmp + '/rust.cjs',
	init +
		`exports.TextModel=class extends require('./ash.cjs').TextModel {constructor(s,opts){super(s,{...opts,textKernel:()=>new Store()});}}`,
);
await build({
	...base,
	stdin: {
		contents: tests.map((name) => "import '" + root + '/src/ash/' + name + ".test.ts';").join('\n'),
		resolveDir: root,
	},
	outfile: tmp + '/tests.cjs',
	plugins: [
		{
			name: 'backend-selection',
			setup(b) {
				b.onResolve({ filter: /^mocha$/ }, () => ({ path: root + '/node_modules/mocha', external: true }));
				// The model bench below uses unmodified production sources. Only the unit
				// suite needs an injected default for tests that construct TextModel directly.
				b.onLoad({ filter: /\/editor\/common\/model\/textModel\.ts$/ }, ({ path }) => {
					const source = readFileSync(path, 'utf8');
					const selection = 'this.textKernel = options.textKernel;';
					if (!source.includes(selection)) throw Error('Backend selection changed. Refusing to test TypeScript twice.');
					return {
						loader: 'ts',
						contents: source.replace(selection, 'this.textKernel = options.textKernel ?? globalThis.testKernel;'),
					};
				});
			},
		},
	],
});
for (const rust of [false, true]) {
	writeFileSync(
		tmp + '/suite.cjs',
		(rust ? init + 'globalThis.testKernel=()=>new Store();' : '') + "require('./tests.cjs');",
	);
	execFileSync(root + '/node_modules/.bin/mocha', ['--timeout', '20000', '--reporter', 'dot', tmp + '/suite.cjs'], {
		stdio: 'inherit',
	});
}
await import('../differential.mjs');
