import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import type { DevelopmentLaunch } from '../../../../platform/debug/common/extensionHostDebug.js';
import { IPluginManagementService, type PluginInstallation, type PluginPackageView } from '../../../../platform/extensionManagement/common/pluginManagementService.js';
import { validateDevelopmentManifest } from '../../../../platform/extensions/common/extensionValidator.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, type IWorkspace } from '../../../../platform/workspace/common/workspace.js';
import { hasDevelopmentPermissions, IWorkspaceTrustApi, IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IExtensionHostService } from '../../extensionHost/common/extensionHostService.js';

interface DevelopmentObserver {
	review(plugin: PluginPackageView): Promise<void>;
	loaded(plugin: PluginPackageView, hasMcpServers: boolean): Promise<void>;
	report(message: string, error?: boolean): void;
}

/** Serializes saves and permission review for a single source. The App Server
 * owns the immutable snapshot. Only its previous identity is kept for replacement. */
export class DevelopmentExtensionLoader extends Disposable {
	private readonly scheduler = this._register(new RunOnceScheduler(() => void this.load(), 450));
	private readonly watch = this._register(new DisposableStore());
	private readonly digestKey: string;
	private loading = false;
	private queued = false;
	private generation = 0;
	private permissionRead = 0;
	private watchedFolder: string | undefined;

	constructor(
		private readonly project: DevelopmentLaunch,
		private readonly source: () => IWorkspace,
		private readonly observer: DevelopmentObserver,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly trust: IWorkspaceTrustManagementService,
		@IWorkspaceTrustApi private readonly grants: IWorkspaceTrustApi,
		@IPluginManagementService private readonly plugins: IPluginManagementService,
		@IFileService private readonly files: IFileService,
		@IStorageService private readonly storage: IStorageService,
		@IExtensionHostService private readonly extensions: IExtensionHostService,
	) {
		super();
		// Reattach after Reload Window only to the snapshot installed by this launch.
		this.digestKey = 'extensionDevelopment.digest.' + project.id;
	}

	private get digest(): string | undefined {
		return this.storage.get(this.digestKey, StorageScope.PROFILE);
	}

	async start(): Promise<void> {
		await this.trust.workspaceTrustInitialized;
		if (this.isDisposed) return;
		this._register(this.grants.onDidChangeTrust(() => this.bind()));
		this._register(this.trust.onDidChangeTrust(() => this.bind()));
		this._register(this.workspace.onDidChangeWorkspaceFolders(() => this.bind()));
		this._register(this.extensions.onDidFail(failure => {
			const digest = this.digest;
			if (digest && (!failure.extensionId || this.extensions.currentSnapshot.extensions.some(runtime =>
				runtime.id === failure.extensionId && runtime.packageDigest === digest))) this.observer.report(failure.message, true);
		}));
		this.bind();
	}

	private get folder() {
		return this.source().folders.find(folder => folder.uri.scheme === 'file' && !folder.uri.authority && folder.uri.fsPath === this.project.root);
	}

	private bind(): void {
		const folder = this.folder;
		const read = ++this.permissionRead;
		// Resolve the effective permissions of this exact runtime directory.
		// Trust of an unrelated Agent conversation cannot authorize a build.
		const access = folder ? this.grants.readWorkspaceDirectory(folder.id) : Promise.resolve(undefined);
		void access.then(permissions => {
			if (this.isDisposed || read !== this.permissionRead) return;
			const allowed = folder && hasDevelopmentPermissions(permissions);
			if (allowed && this.watchedFolder === folder.id) return;
			this.generation++;
			this.watch.clear();
			this.scheduler.cancel();
			this.watchedFolder = allowed ? folder.id : undefined;
			if (allowed) {
				const root = URI.joinPath(folder.uri, this.project.path);
				this.watch.add(this.files.watch(root, { recursive: true, excludes: [] }));
				this.watch.add(this.files.onDidChangeFiles(event => {
					if (event.affects(root)) this.scheduler.schedule();
				}));
				this.scheduler.schedule(0);
				return;
			}
			this.observer.report(localize('extensionDevelopment.waiting', 'Waiting for access to the development folder.'));
		}).catch(error => {
			if (this.isDisposed || read !== this.permissionRead) return;
			this.generation++;
			this.watch.clear();
			this.watchedFolder = undefined;
			this.observer.report(String(error), true);
		});
	}

	isCurrent(installed: PluginInstallation): boolean {
		return !this.isDisposed && this.digest === installed.digest && !!this.watchedFolder && this.watchedFolder === this.folder?.id;
	}

	reload(): void {
		if (!this.isDisposed) this.scheduler.schedule(0);
	}

	private async load(): Promise<void> {
		if (this.loading) { this.queued = true; return; }
		const folder = this.folder;
		const generation = this.generation;
		const active = () => !this.isDisposed && generation === this.generation && this.watchedFolder === folder?.id && this.folder?.id === folder?.id;
		if (!folder || !active()) return;
		this.loading = true;
		try {
			if (!hasDevelopmentPermissions(await this.grants.readWorkspaceDirectory(folder.id)) || !active()) return;
			const manifest = URI.joinPath(folder.uri, this.project.path, '.ash-plugin', 'plugin.json');
			const data = validateDevelopmentManifest(JSON.parse((await this.files.readFile(manifest)).content),
				this.project.target === 'both' ? ['ide', 'agents'] : [this.project.target]);
			const catalog = await this.plugins.list();
			if (!active()) return;
			const digest = this.digest;
			const previous = catalog.packages.find(plugin => plugin.digest === digest);
			if (previous && previous.id !== data.id) {
				throw new Error(localize('extensionDevelopment.idChanged', 'Restart the development window to load an extension with a different ID.'));
			}
			if (!previous && catalog.packages.some(plugin => plugin.id === data.id)) {
				throw new Error(localize('extensionDevelopment.conflict', 'Another installation of {0} exists in this development profile.', data.id));
			}
			const installed = await this.plugins.installLocal(this.project.path, catalog.revision, { folder, previous });
			this.storage.store(this.digestKey, installed.digest, StorageScope.PROFILE, StorageTarget.MACHINE);
			let { plugin, revision } = await this.lookup(installed);
			if (!active()) return;
			const alreadyActive = plugin?.effective;
			if (plugin && !plugin.granted) {
				if (plugin.hasEditorExtensions || plugin.permissions.length) {
					await this.observer.review(plugin);
				} else {
					await this.plugins.grant(plugin, revision);
				}
				({ plugin, revision } = await this.lookup(installed));
			}
			if (!active()) return;
			if (!plugin?.granted) throw new Error(localize('extensionDevelopment.denied', 'Permission was not granted. Save a change to try again.'));
			if (!plugin.enabled) {
				await this.plugins.enable(plugin, revision);
				({ plugin } = await this.lookup(installed));
			}
			if (!active()) return;
			if (!plugin?.effective) throw new Error(localize('extensionDevelopment.inactive', 'The development package is inactive.'));
			if (plugin.hasEditorExtensions && !alreadyActive) await this.extensions.reload();
			if (active()) await this.observer.loaded(plugin, data.hasMcpServers);
		} catch (error) {
			if (active()) this.observer.report(localize('extensionDevelopment.error', 'Extension development failed. {0}', error instanceof Error ? error.message : String(error)), true);
		} finally {
			this.loading = false;
			if (this.queued && !this.isDisposed) { this.queued = false; this.scheduler.schedule(); }
		}
	}

	private async lookup(installation: PluginInstallation): Promise<{ plugin: PluginPackageView | undefined; revision: number; }> {
		const { packages, revision } = await this.plugins.list();
		return { plugin: packages.find(entry => entry.id === installation.id && entry.version === installation.version && entry.digest === installation.digest), revision };
	}
}
