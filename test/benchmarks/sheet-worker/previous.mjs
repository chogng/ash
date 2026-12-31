import { existsSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';

// Keep relative application imports rooted in the checkout. Resolve deleted
// formula handlers and their former npm dependencies from the snapshot.
export function previousFunctions(build, snapshot) {
	const dependencies = resolve(snapshot, 'sheetDependencies.ts');
	if (existsSync(dependencies)) {
		build.onResolve({ filter: /\/sheetDependencies\.js$/ }, ({ resolveDir }) => ({ path: resolve(resolveDir, 'sheetDependencies.ts') }));
		build.onLoad({ filter: /\/sheetDependencies\.ts$/ }, () => ({ contents: readFileSync(dependencies, 'utf8'), loader: 'ts' }));
	}
	const embedded = resolve(snapshot, 'ash_sheet_calc_functions.js');
	if (existsSync(embedded)) build.onResolve({ filter: /ash_sheet_calc_functions\.js$/ }, () => ({ path: embedded }));
	build.onResolve({ filter: /^\.\/[^/]+\.js$/ }, ({ path, resolveDir }) => {
		if (basename(resolveDir) === 'functions') {
			const old = resolve(snapshot, 'functions', path.replace(/\.js$/, '.ts'));
			if (existsSync(old)) return { path: resolve(resolveDir, basename(old)) };
		}
	});
	build.onResolve({ filter: /^\.\/functions\/[^/]+\.js$/ }, ({ path, resolveDir }) => {
		if (existsSync(resolve(snapshot, path.replace(/\.js$/, '.ts')))) {
			return { path: resolve(resolveDir, path.replace(/\.js$/, '.ts')) };
		}
	});
	build.onLoad({ filter: /[/\\](sheetFunctionRuntime|functions[/\\][^/\\]+)\.ts$/ }, ({ path }) => {
		const old = resolve(snapshot, path.endsWith('sheetFunctionRuntime.ts') ? '' : 'functions', basename(path));
		return { contents: readFileSync(old, 'utf8'), loader: 'ts' };
	});
}
