import { installAgentPluginFromRepository } from './agentPluginRepositoryService.js';
import { installedPackage } from './appServerExtensionManagementService.js';
import { decodeBase64, encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { IServerEventApi } from '../../../../platform/agentHost/common/appServerApi.js';
import type { IPluginManagementApi } from '../../../../platform/extensionManagement/common/pluginManagementApi.js';
import type { DevelopmentPluginSource, IPluginManagementService, PluginCatalogView, PluginInstallation, PluginPackageView } from '../../../../platform/extensionManagement/common/pluginManagementService.js';
import { ILocalGitService } from '../../../../platform/git/common/localGitService.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { canceled } from '../../../../base/common/errors.js';
import type { IWorkspaceFolder } from '../../../../platform/workspace/common/workspace.js';
import { type ExtensionsInstalledPackage, ExtensionUiTarget } from '../../../../platform/extensionManagement/common/extensionManagementService.js';

export class AppServerPluginManagementService extends Disposable implements IPluginManagementService {
	declare readonly _serviceBrand: undefined;
	private readonly _onDidChange = this._register(new Emitter<number>());
	readonly onDidChange = this._onDidChange.event;
	private readonly gitInstalls = this._register(new DisposableStore());
	private lastChange?: Pick<PluginCatalogView, 'revision' | 'activationGeneration'>;

	constructor(
		private readonly api: IPluginManagementApi,
		@IServerEventApi events: IServerEventApi,
		@ILocalGitService private readonly git: ILocalGitService,
		@IFileService private readonly files: IFileService,
		@ILogService private readonly log: ILogService,
	) {
		super();
		const subscription = events.subscribe(event => {
			if (event.method === 'plugin/changed') this.announceChange(event.params);
		});
		this._register(toDisposable(() => subscription.dispose()));
	}

	// A local mutation can finish before its broadcast reaches this window. Refresh
	// commands immediately and coalesce the matching update in either arrival order.
	private announceChange({ revision, activationGeneration }: Pick<PluginCatalogView, 'revision' | 'activationGeneration'>): void {
		if (this.isDisposed || (this.lastChange?.revision === revision && this.lastChange.activationGeneration === activationGeneration)) return;
		this.lastChange = { revision, activationGeneration };
		this._onDidChange.fire(revision);
	}

	async list(): Promise<PluginCatalogView> {
		const catalog = await this.api.list();
		return { ...catalog, packages: catalog.packages.map(({ uiTargets, ...plugin }) => ({ ...plugin, ...(uiTargets ? { uiTargets: uiTargets.map(target => target === 'ide' ? ExtensionUiTarget.IDE : ExtensionUiTarget.Agents) } : {}) })) };
	}

	async installLocal(path: string, expectedRevision: number, development?: DevelopmentPluginSource): Promise<PluginInstallation> {
		const result = await this.api.installLocal({
			commandId: `desktop-plugin-install-${crypto.randomUUID()}`, expectedRevision, path,
			dirId: development?.folder.id ?? null,
			...(development?.previous && { replaceDevelopmentDigest: development.previous.digest }),
		});
		this.announceChange(result.command);
		return { id: result.id, version: result.version, digest: result.digest };
	}

	async installArchive(bytes: Uint8Array<ArrayBuffer>, expectedRevision: number, previousDigest?: string): Promise<PluginInstallation | ExtensionsInstalledPackage> {
		const result = await this.api.installArchive({
			commandId: `desktop-plugin-upload-${crypto.randomUUID()}`, expectedRevision,
			dataBase64: encodeBase64(VSBuffer.wrap(bytes)), previousDigest: previousDigest ?? null,
		});
		if (result.source === 'registry') { return installedPackage(result.installation); }
		const { command, id, version, digest } = result.installation;
		this.announceChange(command);
		return { id, version, digest };
	}

	async exportArchive(target: PluginInstallation | { readonly installationId: string; }): Promise<Uint8Array<ArrayBuffer>> {
		const result = await this.api.exportArchive('installationId' in target
			? { source: 'registry', installationId: target.installationId }
			: { source: 'local', id: target.id, version: target.version, digest: target.digest });
		return decodeBase64(result.dataBase64).buffer;
	}

	async installFromGit(
		folder: IWorkspaceFolder,
		url: string,
		reference: string | undefined,
		packagePath: string,
		signal: AbortSignal,
	): Promise<PluginInstallation> {
		const controller = new AbortController();
		const lifetime = this.gitInstalls.add(toDisposable(() => controller.abort()));
		try {
			const lifetimeSignal = AbortSignal.any([signal, controller.signal]);
			return await installAgentPluginFromRepository({ folder, url, reference, packagePath, signal: lifetimeSignal }, this.git, this.files, this.log, async (packageName, operationId) => {
				// Bind installation to the captured folder even if the workspace changed while cloning.
				const catalog = await this.api.list();
				if (lifetimeSignal.aborted) { throw canceled(); }
				const result = await this.api.installLocal({
					commandId: `desktop-plugin-git-${operationId}`,
					expectedRevision: catalog.revision,
					path: packageName,
					dirId: folder.id,
				});
				this.announceChange(result.command);
				return { id: result.id, version: result.version, digest: result.digest };
			});
		} finally {
			this.gitInstalls.delete(lifetime);
			lifetime.dispose();
		}
	}

	async enable(plugin: PluginPackageView, revision: number): Promise<void> {
		this.announceChange(await this.api.enable(command('enable', plugin, revision)));
	}

	async disable(plugin: PluginPackageView, revision: number): Promise<void> {
		this.announceChange(await this.api.disable(command('disable', plugin, revision)));
	}

	async grant(plugin: PluginPackageView, revision: number): Promise<void> {
		this.announceChange(await this.api.grant(command('grant', plugin, revision)));
	}

	async revokeGrant(plugin: PluginPackageView, revision: number): Promise<void> {
		this.announceChange(await this.api.revokeGrant(command('revoke', plugin, revision)));
	}

	async uninstall(plugin: PluginPackageView, revision: number): Promise<void> {
		this.announceChange(await this.api.uninstall(command('uninstall', plugin, revision)));
	}
}

function command(action: string, plugin: PluginPackageView, expectedRevision: number) {
	return {
		commandId: `desktop-plugin-${action}-${crypto.randomUUID()}`,
		expectedRevision,
		id: plugin.id,
		version: plugin.version,
		digest: plugin.digest,
	};
}
