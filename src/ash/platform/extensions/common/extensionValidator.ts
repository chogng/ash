import { localize } from '../../../nls.js';

export function isPackagePath(path: string): boolean {
	return path === '.' || (path.length <= 4096 && path.split('/').every(part =>
		!!part && part !== '.' && part !== '..' && !/[\\:\0\r\n]/u.test(part)));
}

/** Check the development target before asking the package authority to scan
 * the directory. Full manifest and content validation stays in the App Server. */
export function validateDevelopmentManifest(value: unknown, targets: readonly ('ide' | 'agents')[]): { id: string; } {
	const plugin = value as {
		$schema?: unknown; name?: unknown; extensions?: Record<string, {
			id?: unknown; uiTargets?: unknown;
		}>;
	} | null;
	const manifest = plugin?.extensions?.['io.github.chogng.ash'];
	const windows = manifest?.uiTargets;
	if (plugin?.$schema !== 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json' || typeof plugin.name !== 'string' || typeof manifest?.id !== 'string'
		|| (windows !== undefined && (!Array.isArray(windows) || windows.length < 1 || windows.length > 2
			|| windows.some(target => target !== 'ide' && target !== 'agents') || new Set(windows).size !== windows.length
			|| !targets.every(target => windows.includes(target))))) {
		throw new Error(localize('extensionDevelopment.incompatible', 'Check the local plugin manifest and its supported window targets.'));
	}
	return { id: manifest.id };
}
