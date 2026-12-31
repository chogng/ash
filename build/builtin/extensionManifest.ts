import { lstatSync, readdirSync } from 'node:fs';
import { basename, resolve } from 'node:path';

/** Preserve author-declared UI metadata without inferring it from an extension's technical type. */
export function readExtensionUiTargets(value: unknown): readonly ('ide' | 'agents')[] | undefined {
	if (value === undefined) { return undefined; }
	if (!Array.isArray(value) || !value.length || value.length > 2 || new Set(value).size !== value.length || value.some(target => target !== 'ide' && target !== 'agents')) {
		throw new TypeError('ashUiTargets must contain ide, agents, or both without duplicates');
	}
	return value;
}

/** Only call for source directories in the repository's built-in extension root. */
export function readBuiltinFormatPackage(root: string, manifest: {
	readonly publisher?: string; readonly name?: string; readonly private?: boolean;
	readonly ashBuiltinFormats?: unknown; readonly ashUiTargets?: readonly string[]; readonly ashDistribution?: string;
	readonly browser?: unknown; readonly main?: unknown; readonly ashRuntime?: unknown; readonly ashBuiltinEditor?: unknown;
} | undefined) {
	if (manifest?.ashBuiltinFormats === undefined) return undefined;
	if (manifest.ashBuiltinFormats !== true) throw new TypeError(root + ': ashBuiltinFormats must be true');
	if (manifest.publisher !== 'ash' || manifest.name !== basename(root) || manifest.private !== true
		|| manifest.ashDistribution || manifest.browser || manifest.main || manifest.ashRuntime || manifest.ashBuiltinEditor) {
		throw new TypeError('Invalid built-in format package: ' + root);
	}

	// Both public entry points must be regular files. Nested helpers and workers stay private.
	const common = resolve(root, 'common');
	const browser = resolve(root, 'browser');
	const typeEntry = resolve(common, 'api.ts');
	const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
	if (!stat(root)?.isDirectory() || !stat(common)?.isDirectory() || !stat(typeEntry)?.isFile()) {
		throw new TypeError(root + ': expected a regular common/api.ts file');
	}
	const browserEntries: string[] = [];
	for (const directory of stat(browser)?.isDirectory() ? readdirSync(browser, { withFileTypes: true }) : []) {
		if (!directory.isDirectory() || ['test', 'fixtures'].includes(directory.name) || !/^[a-z][a-zA-Z0-9-]*$/u.test(directory.name)) continue;
		const entry = resolve(browser, directory.name, 'api.ts');
		if (stat(entry)?.isFile()) browserEntries.push(entry);
	}
	if (!browserEntries.length) throw new TypeError(root + ': expected at least one browser/<format>/api.ts file');
	return { root, typeEntry, browserEntries };
}
