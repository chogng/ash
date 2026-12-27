import { APP_SERVER_METHODS } from '../../../../../.build/protocol/typescript/index.js';
import { raceCancellationError, RunOnceScheduler } from '../../../base/common/async.js';
import { CancellationTokenSource, throwIfCancelled } from '../../../base/common/cancellation.js';
import { structuralEquals } from '../../../base/common/equals.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { observableValue, type IObservable } from '../../../base/common/observable.js';
import { isRecord } from '../../../base/common/types.js';
import type { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import type { IChannel } from '../../../base/parts/ipc/common/ipc.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { artifactFilesLocation } from '../../artifactCatalog/common/artifactFiles.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { projectMaterialFilesLocation, resolveProjectMaterialFilesDirectory, type ProjectMaterialFilesConfiguration } from '../../projects/common/projectMaterialFiles.js';
import type { DesktopStorageRoots, IProfileStorageService, ProfileStorageOverview, ProfileStorageUsage, ManagedWorktrees, RetainedDirectory, WorktreeCleanupTarget, WorktreePreferences } from '../common/profileStorageService.js';
import { IStorageService, StorageScope, StorageTarget } from '../common/storage.js';

const overviewStorageKey = 'sessions.deviceStorage.usage.v2';

export class DesktopProfileStorageService extends Disposable implements IProfileStorageService {
	declare readonly _serviceBrand: undefined;
	private readonly latestOverview = observableValue<ProfileStorageOverview | ProfileStorageUsage | undefined>(this, undefined);
	readonly overview: IObservable<ProfileStorageUsage | undefined> = this.latestOverview;
	private started = false;
	private watching = false;
	private dirty = false;
	private measurement: { controller: AbortController; result: Promise<ProfileStorageOverview>; } | undefined;
	private readonly backgroundRefresh = this._register(new RunOnceScheduler(() => {
		// A background failure leaves the last result available. A later change or manual refresh can retry.
		if (this.dirty && !this.measurement) void this.refreshOverview().catch(() => undefined);
	}, 1_000));

	constructor(
		private readonly desktop: IChannel,
		private readonly localConnection: AppServerProtocolClient | undefined,
		private readonly profile: URI,
		@IStorageService private readonly storage: IStorageService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) {
		super();
		this.latestOverview.set(readSavedOverview(storage.get(overviewStorageKey, StorageScope.APPLICATION), this.projectFilesRoot(), configuration.getValue<string>(artifactFilesLocation)));
		this._register(configuration.onDidChangeConfiguration(event => {
			if (!event.affectsConfiguration(projectMaterialFilesLocation) && !event.affectsConfiguration(artifactFilesLocation)) return;
			this.latestOverview.set(undefined);
			// The previous estimate includes different files and must not be reused for the new folder.
			if (this.started) void this.refreshOverview().catch(() => undefined);
		}));
		this._register(localConnection?.onNotification(event => {
			if (event.method === 'storage/changed') this.invalidate();
		}));
		this._register(localConnection?.onStateChange(state => {
			this.watching = false;
			if (state === 'ready') this.invalidate();
		}));
		this._register(toDisposable(() => this.measurement?.controller.abort()));
	}

	private get connection(): AppServerProtocolClient {
		if (!this.localConnection) throw new Error('Local App Server is unavailable');
		return this.localConnection;
	}

	async clearDesktopCache(): Promise<void> {
		try {
			await this.desktop.call('clearCache');
		} finally {
			// Partial cleanup can also free space. Keep its result independent of storage measurement.
			if (!this.isDisposed && this.localConnection) void this.refreshOverview().catch(() => undefined);
		}
	}

	async readOverview(signal: AbortSignal): Promise<ProfileStorageOverview> {
		throwIfCancelled(signal);
		// File watches do not cover downtime. A restored estimate can be shown immediately,
		// but only a live measurement supplies the cleanup inventory and establishes a baseline.
		const live = this.latestOverview.get();
		if (this.watching && live && 'worktrees' in live && !this.dirty && !this.measurement) return live;
		return raceCancellationError(this.measurement?.result ?? this.refreshOverview(), signal);
	}

	async refreshOverview(): Promise<ProfileStorageOverview> {
		this.assertNotDisposed();
		const connection = this.connection;
		this.started = true;
		this.watching = false;
		// An explicit refresh supersedes a measurement that started before the user's action.
		this.measurement?.controller.abort();
		this.backgroundRefresh.cancel();
		this.dirty = false;
		const controller = new AbortController();
		const projectFilesRoot = this.projectFilesRoot();
		const result = this.measureOverview(connection, projectFilesRoot, controller.signal).then(overview => {
			throwIfCancelled(controller.signal);
			if (!structuralEquals(this.latestOverview.get(), overview)) {
				this.latestOverview.set(overview);
				const { worktreeAvailableBytes: _, worktrees: _worktrees, ...usage } = overview;
				this.storage.store(overviewStorageKey, JSON.stringify({ ...usage, projectFilesRoot, artifactRoot: this.configuration.getValue<string>(artifactFilesLocation) }), StorageScope.APPLICATION, StorageTarget.MACHINE);
			}
			return overview;
		}).finally(() => {
			if (this.measurement?.controller !== controller) return;
			this.measurement = undefined;
			if (this.dirty && !this.isDisposed) this.backgroundRefresh.schedule();
		});
		this.measurement = { controller, result };
		return result;
	}

	private invalidate(): void {
		if (!this.started) return;
		this.dirty = true;
		if (!this.measurement && !this.backgroundRefresh.isScheduled()) this.backgroundRefresh.schedule();
	}

	private projectFilesRoot(): string {
		return resolveProjectMaterialFilesDirectory(this.profile, this.configuration.getValue<ProjectMaterialFilesConfiguration>(projectMaterialFilesLocation)).root.fsPath;
	}

	private async measureOverview(connection: AppServerProtocolClient, projectFilesRoot: string, signal: AbortSignal): Promise<ProfileStorageOverview> {
		throwIfCancelled(signal);
		const roots = await this.desktop.call<DesktopStorageRoots>('storageRoots').catch(() => undefined);
		throwIfCancelled(signal);
		const { worktrees, desktopBytes, watching, ...overview } = await connection.request(APP_SERVER_METHODS['storage/overview'], { projectFilesRoot, ...roots }, { signal });
		throwIfCancelled(signal);
		const generation = connection.generation;
		using cancellation = new CancellationTokenSource();
		const cancel = () => cancellation.cancel();
		signal.addEventListener('abort', cancel, { once: true });
		let worktreeAvailableBytes: number | undefined;
		try {
			worktreeAvailableBytes = await this.desktop.call<number | undefined>('worktreeAvailableBytes', overview.worktreeRoot, cancellation.token);
		} catch {
			throwIfCancelled(signal);
		} finally {
			signal.removeEventListener('abort', cancel);
		}
		throwIfCancelled(signal);
		this.watching = watching && connection.state === 'ready' && generation === connection.generation;
		const desktop = roots && desktopBytes !== undefined ? { root: roots.desktopRoot, bytes: desktopBytes } : undefined;
		return {
			...overview, desktop, worktreeAvailableBytes,
			complete: overview.complete && desktop !== undefined, worktrees: worktrees.map(({ title, identity, sizeBytes }) => ({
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

	async readRetainedDirectories(sessionIds: readonly string[], signal?: AbortSignal): Promise<readonly RetainedDirectory[]> {
		return (await this.connection.request(APP_SERVER_METHODS['storage/worktree/retained'], { sessionIds: [...sessionIds] }, { signal })).items;
	}

	async openWorktreeDirectory(path: string): Promise<void> {
		await this.desktop.call('openWorktreeDirectory', path);
	}

	async discardRetainedDirectory(directory: RetainedDirectory): Promise<void> {
		if (!directory.discardRevision) throw new Error('Directory is not eligible for removal');
		await this.connection.request(APP_SERVER_METHODS['storage/worktree/discardRetained'], {
			path: directory.path, expectedRevision: directory.discardRevision, confirmed: true,
		});
		this.invalidate();
	}

	async configureWorktrees(preferences: WorktreePreferences, expectedRevision: number): Promise<void> {
		await this.connection.request(APP_SERVER_METHODS['storage/worktree/configure'], {
			commandId: generateUuid(), expectedRevision, preferences,
		});
		this.invalidate();
	}

	async cleanWorktree(worktree: WorktreeCleanupTarget): Promise<void> {
		await this.connection.request(APP_SERVER_METHODS['storage/worktree/cleanup'], {
			sessionId: worktree.sessionId, threadId: worktree.threadId, checkoutRoot: worktree.path, expectedSequence: worktree.revision,
		});
		this.invalidate();
	}
}

function readSavedOverview(raw: string | undefined, projectFilesRoot: string, artifactRoot: string | undefined): ProfileStorageUsage | undefined {
	if (!raw) return undefined;
	try {
		const value: unknown = JSON.parse(raw);
		if (!isRecord(value) || value.projectFilesRoot !== projectFilesRoot || (value.artifactRoot ?? '') !== (artifactRoot ?? '')) return undefined;
		const { profileRoot, worktreeRoot, artifactBytes, desktop, worktreeBytes, sessionBytes, projectFilesBytes, otherBytes, complete } = value;
		if (artifactBytes !== undefined && !isByteCount(artifactBytes)) return undefined;
		if (!isStoragePath(profileRoot) || !isStoragePath(worktreeRoot) || typeof complete !== 'boolean'
			|| !isByteCount(worktreeBytes) || !isByteCount(sessionBytes) || !isByteCount(projectFilesBytes) || !isByteCount(otherBytes)) return undefined;
		let desktopUsage: ProfileStorageUsage['desktop'];
		if (desktop !== undefined) {
			if (!isRecord(desktop) || !isStoragePath(desktop.root) || !isByteCount(desktop.bytes)) return undefined;
			desktopUsage = { root: desktop.root, bytes: desktop.bytes };
		}
		if (complete && !desktopUsage) return undefined;
		return { profileRoot, worktreeRoot, ...(artifactBytes !== undefined && { artifactBytes }), desktop: desktopUsage, worktreeBytes, sessionBytes, projectFilesBytes, otherBytes, complete };
	} catch {
		return undefined;
	}
}

function isStoragePath(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= 32_768 && !value.includes('\0');
}

function isByteCount(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
