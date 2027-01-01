import type { LoadHookSync, ResolveHookSync } from 'node:module';
import { relative, resolve as resolvePath } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cssModule = /\.css(?:\?inline)?$/;

export const resolve: ResolveHookSync = (specifier, context, nextResolve) => {
	// Incremental test output relocates source modules. Generated WASM stays at the repository root.
	const binding = /^(?:\.\.\/)+(\.build\/(?:canvas(?:-geometry)?\/web\/ash_canvas(?:_geometry)?|sheet-calc\/web\/ash_sheet_calc)(?:_runtime)?\.js)$/.exec(specifier);
	if (binding) {
		const url = new URL('../../' + binding[1], import.meta.url);
		if (binding[1].includes('/ash_sheet_calc') || binding[1].endsWith('/ash_canvas_runtime.js')) {
			url.pathname = url.pathname.replace(/_runtime\.js$/, '.js');
			url.search = 'node';
		}
		return { shortCircuit: true, url: url.href };
	}
	if (specifier.startsWith('ash:editor/')) {
		specifier = pathToFileURL(resolvePath(process.env.ASH_UNIT_TEST_OUTPUT_DIRECTORY ?? resolvePath(import.meta.dirname, '../../.build/desktop/test'), 'src/ash', specifier.slice('ash:editor/'.length))).href;
	}
	if (!cssModule.test(specifier)) {
		return nextResolve(specifier, context);
	}
	return {
		shortCircuit: true,
		url: new URL(specifier, context.parentURL).href,
	};
};

export const load: LoadHookSync = (url, context, nextLoad) => {
	const eager = /\/\.build\/(?:sheet-calc|canvas)\/web\/(ash_sheet_calc|ash_canvas)\.js\?node$/.exec(url);
	if (eager) {
		// Synchronous model tests run without the browser editor's async open step.
		return {
			format: 'module', shortCircuit: true,
			source: `import { readFileSync } from 'node:fs';
				import { initSync } from './${eager[1]}.js';
				export * from './${eager[1]}.js';
				export { default } from './${eager[1]}.js';
				initSync({ module: readFileSync(new URL('./${eager[1]}_bg.wasm', import.meta.url)) });`,
		};
	}
	const runtime = /\/\.build\/canvas-geometry\/web\/(ash_canvas_geometry)_runtime\.js$/.exec(url);
	if (runtime) {
		// Node's fetch does not support the file URL used by the generated browser initializer.
		return {
			format: 'module', shortCircuit: true,
			source: `import { readFileSync } from 'node:fs';
				import { initSync } from './${runtime[1]}.js';
				export * from './${runtime[1]}.js';
				export default async function initialize() {
					return initSync({ module: readFileSync(new URL('./${runtime[1]}_bg.wasm', import.meta.url)) });
				}`,
		};
	}
	if (!cssModule.test(url)) {
		return nextLoad(url, context);
	}
	if (url.endsWith('?inline')) {
		const emitted = fileURLToPath(url);
		const repository = resolvePath(import.meta.dirname, '../..');
		const output = process.env.ASH_UNIT_TEST_OUTPUT_DIRECTORY ?? resolvePath(repository, '.build/desktop/test');
		const source = existsSync(emitted) ? emitted : resolvePath(repository, relative(output, emitted));
		return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(readFileSync(source, 'utf8'))};` };
	}
	return {
		format: 'module',
		shortCircuit: true,
		source: '',
	};
};
