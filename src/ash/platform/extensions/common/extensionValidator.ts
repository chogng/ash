import { localize } from '../../../nls.js';

export function isPackagePath(path: string): boolean {
	return path === '.' || (path.length <= 4096 && path.split('/').every(part =>
		!!part && part !== '.' && part !== '..' && !/[\\:\0\r\n]/u.test(part)));
}

/** Check the development target before asking the package authority to scan
 * the directory. Full manifest and content validation stays in the App Server. */
export async function validateDevelopmentManifest(value: unknown, targets: readonly ('ide' | 'agents')[]): Promise<{ id: string; }> {
	const plugin = value as {
		$schema?: unknown; name?: unknown; extensions?: Record<string, {
			id?: unknown; uiTargets?: unknown; supported_windows?: unknown;
		}>;
	} | null;
	const manifest = plugin?.extensions?.['io.github.chogng.ash'];
	const windows = manifest?.supported_windows ?? manifest?.uiTargets;
	if (plugin?.$schema !== 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json' || typeof plugin.name !== 'string'
		|| !/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/u.test(plugin.name)
		|| (manifest?.id !== undefined && typeof manifest.id !== 'string')
		|| (windows !== undefined && (!Array.isArray(windows) || windows.length < 1 || windows.length > 2
			|| windows.some(target => target !== 'ide' && target !== 'agents') || new Set(windows).size !== windows.length
			|| !targets.every(target => windows.includes(target))))) {
		throw new Error(localize('extensionDevelopment.incompatible', 'Check the local plugin manifest and its supported window targets.'));
	}
	if (manifest?.id !== undefined) return { id: manifest.id };
	// Match the installation authority's collision-free ID for dotted plugin names.
	if (!plugin.name.includes('.')) return { id: 'agent/' + plugin.name };
	const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(plugin.name));
	return { id: 'agent-dot/' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('') };
}
