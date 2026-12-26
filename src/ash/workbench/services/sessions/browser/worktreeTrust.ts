import { addDisposableListener } from '../../../../base/browser/dom.js';
import { TaskQueue } from '../../../../base/common/async.js';
import { throwIfCancelled } from '../../../../base/common/cancellation.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { DesktopSessionFolder } from '../../../../platform/storage/common/profileStorageService.js';
import { DEVELOPMENT_DIR_PERMISSIONS, hasDevelopmentPermissions, type IWorkspaceTrustApi, type WorkspaceTrustPermission } from '../../../../platform/workspace/common/workspaceTrust.js';

type SessionFolderTrust = Pick<IWorkspaceTrustApi, 'readDirectory' | 'createGrant' | 'persistGrant'>;
type OnConnectionState = (listener: (state: string) => void) => IDisposable;

interface SessionFolderPermissions {
	readonly path: string;
	readonly permissions: readonly WorkspaceTrustPermission[] | undefined;
}

/** Serialize allocations because grants share the local profile's configuration revision. */
export function createSessionFolderAllocator<Args extends unknown[]>(
	allocate: (id: string, ...args: Args) => Promise<DesktopSessionFolder>,
	trust: SessionFolderTrust,
	onConnectionState: OnConnectionState,
): (id: string, ...args: Args) => Promise<string> {
	const queue = new TaskQueue();
	return (id, ...args) => queue.schedule(async () => {
		const { path, created } = await allocate(id, ...args);
		if (created) {
			// Never upgrade an existing restriction. The provider checks trust again before use.
			await authorizeSessionFolders(
				trust, onConnectionState,
				async missing => missing.every(folder => folder.path === path && folder.permissions === undefined),
				[path], new AbortController().signal,
			);
		}
		return path;
	});
}

/** Confirms missing development grants and keeps the request bound to the captured host. */
export async function authorizeSessionFolders(
	trust: SessionFolderTrust,
	onConnectionState: OnConnectionState,
	confirmFoldersTrust: (folders: readonly SessionFolderPermissions[], signal: AbortSignal) => Promise<boolean>,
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

	const confirmed = await confirmFoldersTrust(missing, controller.signal);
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
