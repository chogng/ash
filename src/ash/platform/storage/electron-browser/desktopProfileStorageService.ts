import { APP_SERVER_METHODS } from '../../../../../.build/protocol/typescript/index.js';
import { CancellationTokenSource, throwIfCancelled } from '../../../base/common/cancellation.js';
import { generateUuid } from '../../../base/common/uuid.js';
import type { IChannel } from '../../../base/parts/ipc/common/ipc.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import type { DesktopStorageUsage, IProfileStorageService, ProfileStorageOverview, ManagedWorktrees, WorktreeCleanupTarget, WorktreePreferences } from '../common/profileStorageService.js';

export class DesktopProfileStorageService implements IProfileStorageService {
	declare readonly _serviceBrand: undefined;

	constructor(private readonly connection: AppServerProtocolClient, private readonly desktop: IChannel) { }

	async readOverview(signal: AbortSignal): Promise<ProfileStorageOverview> {
		const { worktrees, ...overview } = await this.connection.request(APP_SERVER_METHODS['storage/overview'], {}, { signal });
		throwIfCancelled(signal);
		using cancellation = new CancellationTokenSource();
		const cancel = () => cancellation.cancel();
		signal.addEventListener('abort', cancel, { once: true });
		let desktop: DesktopStorageUsage | undefined;
		try {
			desktop = await this.desktop.call<DesktopStorageUsage>('measure', overview.worktreeRoot, cancellation.token);
		} catch {
			throwIfCancelled(signal);
		} finally {
			signal.removeEventListener('abort', cancel);
		}
		return {
			...overview, desktopRoot: desktop?.root, worktreeAvailableBytes: desktop?.worktreeAvailableBytes,
			otherBytes: overview.otherBytes + (desktop?.bytes ?? 0), complete: overview.complete && (desktop?.complete ?? false), worktrees: worktrees.map(({ title, identity, sizeBytes }) => ({
				title, sizeBytes, sessionId: identity.sessionId, threadId: identity.threadId, path: identity.checkoutRoot, revision: identity.expectedSequence,
			}))
		};
	}

	async readWorktrees(signal: AbortSignal): Promise<ManagedWorktrees> {
		const { items, ...settings } = await this.connection.request(APP_SERVER_METHODS['storage/worktree/list'], {}, { signal });
		return {
			...settings,
			items: items.map(({ title, active, checkoutRoot, cleanup }) => ({
				title, active, path: checkoutRoot,
				cleanup: cleanup ? {
					path: cleanup.checkoutRoot, sessionId: cleanup.sessionId, threadId: cleanup.threadId, revision: cleanup.expectedSequence,
				} : undefined,
			})),
		};
	}

	async configureWorktrees(preferences: WorktreePreferences, expectedRevision: number): Promise<void> {
		await this.connection.request(APP_SERVER_METHODS['storage/worktree/configure'], {
			commandId: generateUuid(), expectedRevision, preferences,
		});
	}

	async cleanWorktree(worktree: WorktreeCleanupTarget): Promise<void> {
		await this.connection.request(APP_SERVER_METHODS['storage/worktree/cleanup'], {
			sessionId: worktree.sessionId, threadId: worktree.threadId, checkoutRoot: worktree.path, expectedSequence: worktree.revision,
		});
	}
}
