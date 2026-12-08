import { addDisposableListener } from '../../../../base/browser/dom.js';
import { throwIfCancelled } from '../../../../base/common/cancellation.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { DEVELOPMENT_DIR_PERMISSIONS, hasDevelopmentPermissions, type IWorkspaceTrustApi } from '../../../../platform/workspace/common/workspaceTrust.js';

/** Confirms missing development grants and keeps the request bound to the captured host. */
export async function authorizeSessionFolders(
	trust: Pick<IWorkspaceTrustApi, 'readDirectory' | 'createGrant' | 'persistGrant'>,
	onConnectionState: (listener: (state: string) => void) => IDisposable,
	confirmFoldersTrust: (paths: readonly string[], signal: AbortSignal) => Promise<boolean>,
	paths: readonly string[],
	signal: AbortSignal,
	options?: { readonly onTrustDeclined?: () => void; readonly explicitGrant?: boolean; },
): Promise<boolean> {
	const controller = new AbortController();
	using selection = addDisposableListener(signal, 'abort', () => controller.abort(), { once: true });
	using connection = onConnectionState(state => {
		if (state !== 'ready') { controller.abort(); }
	});
	throwIfCancelled(signal);
	const read = async (path: string) => {
		const directory = await trust.readDirectory(path);
		throwIfCancelled(controller.signal);
		const permissions = directory.permissions ?? (options?.explicitGrant ? undefined : directory.inheritedWorkspacePermissions);
		return { path, dir: directory.dir, permissions, trusted: hasDevelopmentPermissions(permissions) };
	};
	const existing = await Promise.all(paths.map(read));
	const missing = existing.filter(folder => !folder.trusted);
	if (!missing.length) return true;

	const confirmed = await confirmFoldersTrust(missing.map(folder => folder.path), controller.signal);
	throwIfCancelled(controller.signal);
	if (!confirmed) {
		options?.onTrustDeclined?.();
		return false;
	}
	// Each write uses the latest revision. A retry can reuse grants saved before a later write failed.
	for (const folder of existing) {
		const grant = folder.trusted ? undefined : await trust.createGrant(folder.path, DEVELOPMENT_DIR_PERMISSIONS);
		const current = await read(folder.path);
		// A concurrent grant wins, but a moved alias or revoked grant requires a fresh decision.
		if (current.dir !== folder.dir) return false;
		if (current.trusted) continue;
		if (!grant || !structuralEquals(current.permissions, folder.permissions)) return false;
		await trust.persistGrant(folder.path, grant);
		throwIfCancelled(controller.signal);
	}
	return true;
}
