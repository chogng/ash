import { localize } from '../../../nls.js';

export function isPackagePath(path: string): boolean {
	return path === '.' || (path.length <= 4096 && path.split('/').every(part =>
		!!part && part !== '.' && part !== '..' && !/[\\:\0\r\n]/u.test(part)));
}

/** Check the development target before asking the package authority to scan
 * the directory. Full manifest and content validation stays in the App Server. */
export function validateDevelopmentManifest(value: unknown, targets: readonly ('ide' | 'agents')[]): { id: string; hasMcpServers: boolean; } {
	const manifest = value as { schemaVersion?: unknown; id?: unknown; version?: unknown; uiTargets?: unknown; contributions?: { mcpServers?: unknown; }; } | null;
	const windows = manifest?.uiTargets;
	if (manifest?.schemaVersion !== 1 || typeof manifest.id !== 'string' || typeof manifest.version !== 'string'
		|| (windows !== undefined && (!Array.isArray(windows) || windows.length < 1 || windows.length > 2
			|| windows.some(target => target !== 'ide' && target !== 'agents') || new Set(windows).size !== windows.length
			|| !targets.every(target => windows.includes(target))))) {
		throw new Error(localize('extensionDevelopment.incompatible', 'Check the local plugin manifest and its supported window targets.'));
	}
	const servers = manifest.contributions?.mcpServers;
	return { id: manifest.id, hasMcpServers: Array.isArray(servers) && servers.length > 0 };
}
