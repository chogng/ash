import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const layout = JSON.parse(readFileSync(resolve(import.meta.dirname, '../source-layout.json'), 'utf8'));
export const productResources = new Map(Object.entries<string>(layout.productResources).map(([name, file]) => [file, name]));
export const terminalCrates = new Set<string>(layout.terminalCrates);
export const nativeExtensions = new Set(Object.keys(layout.nativeExtensionBinaries));
const internalExtensions: Record<string, { source: string; }> = layout.internalExtensionBinaries;

/** Rust helpers owned by in-process extensions are already covered by the crates watcher. */
export function internalExtensionSource(file: string): string | undefined {
	const path = file.replaceAll('\\', '/');
	if (!path.endsWith('.rs')) return undefined;
	return Object.keys(internalExtensions).find(name => path.startsWith(internalExtensions[name].source));
}

/** Native implementation and compiled catalog paths are not browser resources.
 * Webview and adapter scripts can also live under src and need the resource build. */
export function isNativeExtensionSource(file: string): boolean {
	const normalized = file.replaceAll('\\', '/');
	if (normalized === 'extensions/github/agent/tools.yaml') return true;
	const match = /^extensions\/([^/]+)\/src\/.+\.rs$/u.exec(normalized);
	return !!match && nativeExtensions.has(match[1]);
}

const languageFields: Record<string, readonly string[]> = layout.languageExtensionFields;
export const languageExtensions = new Set(Object.keys(languageFields));

/** Only the launch fields can travel independently of the prepared extension catalog.
 * Keep the rest of the manifest as a baseline so mixed edits still refresh resources. */
export function languageSourceFilter(extensionsRoot: string): (file: string) => boolean {
	function signature(name: string): string | undefined {
		try {
			const manifest = JSON.parse(readFileSync(resolve(extensionsRoot, name, 'package.json'), 'utf8'));
			const servers = manifest.ashLanguageServers?.servers;
			if (Array.isArray(servers) && servers.length === 1 && servers[0]) {
				for (const key of languageFields[name]) delete servers[0][key];
			}
			return JSON.stringify(manifest);
		} catch {
			return undefined;
		}
	}
	const baseline = new Map([...languageExtensions].map(name => [name, signature(name)]));
	return file => {
		const path = file.replaceAll('\\', '/');
		const name = path.split('/')[1];
		if (!languageExtensions.has(name)) return false;
		if (path !== `extensions/${name}/package.json`) {
			return languageFields[name].includes('entrypoint') && /\.(?:mjs|cjs)$/u.test(path);
		}
		const current = signature(name);
		// A partial write must fail in the isolated publisher, leaving the live host alone.
		return current === undefined || current === baseline.get(name);
	};
}
