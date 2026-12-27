import { extensionFeaturesRegistry } from './extensionFeatures.js';
import { isPackageIconPath, loadPackageIcon } from './resourceIcon.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { isRecord } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConnectorService } from '../../../../platform/connectors/common/connectorService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IGlobalExtensionEnablementService } from '../../../../platform/extensionManagement/common/extensionManagement.js';
import { canUpdatePackage, type ExtensionsInstalledPackage, ExtensionUiTarget, findPackageInstallation, IExtensionManagementService } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IPluginManagementService, type PluginPackageView } from '../../../../platform/extensionManagement/common/pluginManagementService.js';
import { toExtensionResourceURI } from '../../../../platform/extensionResourceLoader/common/extensionResourceLoader.js';
import { IExtensionApi, type ExtensionDescriptor } from '../../../../platform/extensions/common/extensionApi.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IMcpServerManagementService } from '../../../../platform/mcp/common/mcpServerManagementService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { MainThreadLocalization } from '../../../api/browser/mainThreadLocalization.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { AgentPluginEditorInput } from '../common/agentPluginEditorInput.js';
import { getExtensionAttribution } from '../common/extensionAttribution.js';
import { ExtensionsInput, ExtensionsInputSource, getPackageDisplayIdentity } from '../common/extensionsInput.js';
import { packageFacts, releaseMetadata } from './extensionReleaseFacts.js';
import { changeExtensionPackage, offerPackageSignIn } from './extensionPackageActions.js';
import { exportPluginArchive, installPluginArchive, pickPluginArchive } from './pluginArchive.js';
import { builtInPluginRegistry } from './agentPluginEditor/builtInPluginRegistry.js';
import { reviewLocalExtensionPermissions, uninstallAgentPlugin } from './agentPluginActions.js';
import { BuiltInProviderModel, declaresToolPermissions, findInstalledPlugin, getBuiltInAgentPlugin, getRegistryPluginIcon } from './agentPluginEditor/agentPluginItems.js';
import {
	extensionDetailRegistry, type ExtensionDetailAction, type ExtensionDetailContext, type ExtensionDetailDocument,
	type ExtensionDetailEnablement, type ExtensionDetailFacts, type ExtensionDetailIcon, type ExtensionDetailProvider,
	type ExtensionDetailResource, type ExtensionDetailSection, type ExtensionDetails,
} from './extensionDetails.js';
import { changeExtensionEnablement, reviewExtensionExecution } from './extensionsActions.js';

interface LocalizedPackage {
	readonly descriptor: ExtensionDescriptor;
	readonly generation: number;
	readonly manifest: Record<string, unknown>;
}

class PackageDetailsProviders {
	private readonly localization: MainThreadLocalization;

	constructor(
		private readonly input: ExtensionsInput,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@IGlobalExtensionEnablementService private readonly enablement: IGlobalExtensionEnablementService,
		@IPluginManagementService private readonly plugins: IPluginManagementService,
		@IMcpServerManagementService private readonly mcpManagement: IMcpServerManagementService,
		@IConnectorService private readonly connectors: IConnectorService,
		@IEditorService private readonly editors: IEditorService,
		@IExtensionApi private readonly editorExtensions: IExtensionApi,
		@IOpenerService private readonly opener: IOpenerService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ICommandService private readonly commands: ICommandService,
		@IClipboardService private readonly clipboard: IClipboardService,
	) {
		this.localization = instantiation.createInstance(MainThreadLocalization);
	}

	public builtIn(): ExtensionDetailProvider {
		return {
			onDidChange: Event.any(this.extensions.onDidChangeInstalled, this.enablement.onDidChangeEnablement, this.connectors.onDidChange),
			preview: () => ({ ...this.preview(), icon: null }),
			resolve: context => this.resolveBuiltIn(context),
		};
	}

	public local(): ExtensionDetailProvider {
		return {
			onDidChange: this.plugins.onDidChange,
			preview: () => this.preview(),
			resolve: context => this.resolveLocal(context),
		};
	}

	public registry(): ExtensionDetailProvider {
		const { id, version, packageType } = this.input.summary;
		const icon: ExtensionDetailIcon = {
			glyph: packageType === 'skill' ? Lxicon.skill : getRegistryPluginIcon(id),
			loadRegistryIcon: () => this.extensions.getPackageIcon(id, version),
		};
		// Installed summaries may not include the package type until resolution.
		const checkManifest = packageType === 'editorExtension' || packageType === 'editor' || packageType === 'installed';
		return {
			onDidChange: Event.any(this.extensions.onDidChangeInstalled, this.enablement.onDidChangeEnablement, this.mcpManagement.onDidChange, this.connectors.onDidChange),
			preview: () => ({ ...this.preview(), icon: checkManifest ? null : icon }),
			resolve: context => this.resolveRegistry(context, icon),
		};
	}

	private preview(): ExtensionDetails {
		const { summary } = this.input;
		const icon = this.input.getIcon();
		const facts = packageFacts(this.input.source, { id: summary.id, version: summary.version, uiTargets: summary.uiTargets });
		return {
			title: summary.displayName, description: summary.description, metadata: releaseMetadata(facts),
			facts,
			icon: { glyph: Lxicon.extensions, uri: icon instanceof URI ? icon : undefined },
		};
	}

	private async resolveBuiltIn(context: ExtensionDetailContext): Promise<void> {
		const catalog = await this.editorExtensions.list('cached', { includeDisabled: true });
		if (!context.isCurrent()) { return; }
		const extension = catalog.extensions.find(value => value.sourceKind === 'builtIn' && value.id === this.input.summary.id);
		if (!extension) { throw new Error(localize({ bundle: 'ash.extensions', key: 'extensionMissing' }, 'This extension is no longer installed. Refresh Extensions.')); }
		const manifest = JSON.parse(await this.localization.localizeManifest(extension.id, extension.manifestJson, catalog.generation));
		if (!context.isCurrent()) { return; }
		const plugin = getBuiltInAgentPlugin(manifest, context.document, context.target);
		const facts = packageFacts(this.input.source, {
			id: extension.id, version: extension.version, uiTargets: manifest.ashUiTargets,
			updatedAt: plugin?.updatedAt, author: plugin ? getExtensionAttribution(manifest) : undefined,
		});
		context.update({
			facts, status: '', overview: plugin?.overview,
			secondaryActions: plugin && context.target === ExtensionUiTarget.Agents
				? this.pluginMenu({
					update: () => this.updateBuiltIn(context, extension.id),
					unavailable: localize({ bundle: 'ash.extensions', key: 'pluginBundled' }, 'Built-in plugins are included with Ash and cannot be exported or uninstalled separately.'),
				}) : undefined,
		});
		if (plugin && context.target === ExtensionUiTarget.Agents) {
			void this.findCompanion(extension.id).then(companion => {
				if (companion && context.isCurrent()) {
					this.showAvailableUpdate(context, companion, [], () => this.updateBuiltIn(context, extension.id));
				}
			}, () => undefined);
		}
		const fallback = plugin ? { glyph: plugin.icon } : this.preview().icon;
		void this.loadPackageDocument(context, facts, fallback, { descriptor: extension, generation: catalog.generation, manifest });
		if ((manifest.ashRuntime?.kind === 'rust' && !manifest.browser) || !!manifest.ashLanguageServers) {
			const capabilities: string[] = manifest.ashRuntime?.capabilities ?? manifest.ashLanguageServers?.servers?.map((server: { id: string; }) => server.id) ?? [];
			const showPermissions = context.target === ExtensionUiTarget.Agents && plugin && declaresToolPermissions(plugin);
			const withoutProvider = (providerState: 'loading' | 'failed') => extensionFeaturesRegistry.resolve({
				source: ExtensionsInputSource.BuiltIn, plugin, capabilities, enabled: false, providerState,
			}, this.input, context, this.instantiation);
			const read = this.extensions.listBuiltInProviders().catch(() => undefined);
			if (showPermissions) { await withoutProvider('loading'); }
			const catalog = await read;
			if (!context.isCurrent()) { return; }
			const provider = catalog?.providers.find(value => value.id === extension.id);
			if (!catalog || !provider) {
				context.update({ status: localize({ bundle: 'ash.extensions', key: 'backendUnavailable' }, 'This provider is unavailable on the connected backend.') });
				if (showPermissions) { await withoutProvider('failed'); }
				return;
			}
			const backend = new BuiltInProviderModel(provider, catalog);
			const status = catalog.canChangeEnablement ? '' : localize({ bundle: 'ash.extensions', key: 'providerEnablementReadOnly' }, 'This connection cannot enable or disable backend providers. Use an authorized desktop or remote host to manage this provider.');
			context.own(autorun(reader => {
				const current = backend.provider.read(reader);
				context.update({ enablement: this.switchEnablement(current.enabled, backend.canChangeEnablement), status });
			}));
			// Catalog-backed connectors depend on a separate account generation and need full resolution.
			if (provider.connectorId === undefined) {
				context.update({
					refresh: async isCurrent => {
						const next = await this.extensions.listBuiltInProviders().catch(() => undefined);
						return !isCurrent() || (!!next && backend.update(next));
					},
				});
			}
			await extensionFeaturesRegistry.resolve({
				source: ExtensionsInputSource.BuiltIn, plugin, backend, capabilities,
			}, this.input, context, this.instantiation);
			return;
		}
		const enabled = !this.enablement.getDisabledExtensions().some(value => value.id === extension.id.toLowerCase());
		const features = Object.keys(manifest.contributes ?? {});
		context.update({ enablement: this.switchEnablement(enabled), status: '' });
		await extensionFeaturesRegistry.resolve({
			source: ExtensionsInputSource.BuiltIn, plugin, enabled, capabilities: features,
		}, this.input, context, this.instantiation);
	}

	private async findCompanion(id: string): Promise<ExtensionsInstalledPackage | undefined> {
		const ids = builtInPluginRegistry.get(id)?.registryIds;
		if (!ids?.length) return undefined;
		const packages = await this.extensions.listInstalled();
		return packages.find(item => ids.includes(item.package.id) && item.state === 'installed');
	}

	private showAvailableUpdate(context: ExtensionDetailContext, installation: ExtensionsInstalledPackage, actions: readonly ExtensionDetailAction[], run: () => Promise<void>): void {
		// A slow registry must not block the installed plugin's connectors or skills.
		void this.extensions.get(installation.successorId ?? installation.package.id).then(latest => {
			if (!context.isCurrent() || !canUpdatePackage(installation, latest.package.id, latest.package.version)) return;
			context.update({ actions: [...actions, updateAction(run)] });
		}, () => undefined);
	}

	private async updateBuiltIn(context: ExtensionDetailContext, id: string): Promise<void> {
		const companion = await this.findCompanion(id);
		if (!context.isCurrent()) { return; }
		if (companion) {
			await changeExtensionPackage(this.extensions, this.dialogs, this.notifications, 'update', undefined, companion);
			await context.refresh();
			return;
		}
		context.showStatus(localize({ bundle: 'ash.extensions', key: 'pluginUpdateWithAsh' }, 'This plugin is updated with Ash.'));
		await this.commands.executeCommand('update.checkForUpdate');
	}

	private async updateLocal(context: ExtensionDetailContext, plugin: PluginPackageView): Promise<void> {
		const files = await pickPluginArchive(context.document, context.signal);
		if (!files?.length || !context.isCurrent()) { return; }
		if (plugin.enabled || plugin.granted) {
			const review = await this.dialogs.confirm({
				message: localize({ bundle: 'ash.extensions', key: 'pluginReplace' }, 'Update {0} from {1}?', plugin.displayName, files[0]!.name),
				detail: localize({ bundle: 'ash.extensions', key: 'pluginReplaceNotice' }, 'The new version starts disabled and needs separate permission approval.'),
				primaryButton: localize({ bundle: 'ash.extensions', key: 'update' }, 'Update'),
			});
			if (!review.confirmed || !context.isCurrent()) { return; }
		}
		const updated = await installPluginArchive(this.plugins, files, context.signal, plugin);
		if (updated) { await context.refresh(updated); }
	}

	private async resolveLocal(context: ExtensionDetailContext): Promise<void> {
		const { packages } = await this.plugins.list();
		if (!context.isCurrent()) { return; }
		const plugin = findInstalledPlugin(packages, this.input);
		if (!plugin) { throw new Error(localize({ bundle: 'ash.extensions', key: 'extensionMissing' }, 'This extension is no longer installed. Refresh Extensions.')); }
		const sections = packageSections(context.target, plugin.digest);
		const canUninstall = !plugin.enabled && !plugin.granted;
		const offerSignIn = async () => {
			if (plugin.effective || !plugin.mcpServers?.some(server => server.connectors.length)) { return; }
			const current = (await this.plugins.list()).packages.find(item => item.id === plugin.id && item.digest === plugin.digest);
			if (current?.effective) {
				offerPackageSignIn(current.id, 'local', this.instantiation, this.dialogs, this.notifications);
			}
		};
		const uninstall = async () => {
			if (await uninstallAgentPlugin(plugin, this.plugins, this.dialogs)) {
				context.dismiss(localize({ bundle: 'ash.extensions', key: 'uninstalled' }, 'Uninstalled'));
			}
		};
		const actions: ExtensionDetailAction[] = [{
			label: plugin.granted ? localize({ bundle: 'ash.extensions', key: 'revokeLocalExtension' }, 'Revoke permissions') : localize({ bundle: 'ash.extensions', key: 'grantLocalExtension' }, 'Grant permissions'),
			enabled: plugin.granted || !plugin.revoked,
			run: async () => { await reviewLocalExtensionPermissions(plugin, this.plugins, this.dialogs); await offerSignIn(); await context.refresh(); },
		}];
		if (context.target === ExtensionUiTarget.IDE) {
			actions.push({ label: localize({ bundle: 'ash.extensions', key: 'uninstall' }, 'Uninstall'), enabled: canUninstall, run: uninstall });
		}
		context.update({
			title: plugin.displayName,
			description: plugin.description ?? this.input.summary.description,
			facts: packageFacts(this.input.source, plugin),
			sections,
			enablement: {
				...this.switchEnablement(plugin.enabled, plugin.enabled || !plugin.revoked),
				change: async checked => {
					using target = new AgentPluginEditorInput(this.input.summary, plugin.digest);
					await this.setEnabled(target, checked);
					if (checked) { await offerSignIn(); }
				},
			},
			actions,
			secondaryActions: context.target === ExtensionUiTarget.Agents ? this.pluginMenu({
				update: plugin.revoked ? undefined : () => this.updateLocal(context, plugin),
				updateUnavailable: plugin.revoked ? localize({ bundle: 'ash.extensions', key: 'pluginRevoked' }, 'Revoked plugins cannot be updated.') : undefined,
				export: () => exportPluginArchive(this.plugins, plugin, `${plugin.id}-${plugin.version}`, context.document, context.signal),
				uninstall: canUninstall ? uninstall : undefined,
				unavailable: localize({ bundle: 'ash.extensions', key: 'pluginInUse' }, 'Disable the plugin and revoke its permissions before uninstalling.'),
			}) : undefined,
			status: '',
		});
		await extensionFeaturesRegistry.resolve({ source: ExtensionsInputSource.Local, plugin }, this.input, context, this.instantiation, sections);
	}

	private async resolveRegistry(context: ExtensionDetailContext, icon: ExtensionDetailIcon): Promise<void> {
		const { input } = this;
		const installed = await this.extensions.listInstalled();
		if (!context.isCurrent()) { return; }
		const installation = installed.find(entry => input.installationId ? entry.installationId === input.installationId : entry.package.id === input.summary.id && entry.package.version === input.summary.version);
		// An installation remains manageable when its registry cannot be reached.
		const details = await this.extensions.get(input.summary.id, input.summary.version).catch(error => {
			if (!installation) { throw error; }
			return undefined;
		});
		if (!context.isCurrent()) { return; }
		const facts = packageFacts(details?.source === 'offline' ? 'offline' : input.source, {
			id: input.summary.id, version: input.summary.version,
			uiTargets: details ? details.uiTargets : input.summary.uiTargets,
			license: details?.license, developer: details?.developer, updatedAt: details?.updatedAt,
			...(installation
				? { installedSizeBytes: installation.installedSizeBytes }
				: { downloadSizeBytes: details?.downloadSizeBytes, archiveSizeBytes: details?.archiveSizeBytes }),
		});
		const sections = packageSections(context.target, installation?.package.digest);
		const description = details?.description ?? input.summary.description;
		const packageType = details?.packageType ?? input.summary.packageType;
		const current = findPackageInstallation(installed, input.summary.id);
		const hasInstalled = !!current;
		const upgrade = !installation && current && details && canUpdatePackage(current, details.package.id, details.package.version) ? current : undefined;
		const actions: ExtensionDetailAction[] = [];
		let secondaryActions: IAction[] | undefined;
		const mutate = async (operation: 'install' | 'update' | 'uninstall') => {
			const result = await changeExtensionPackage(this.extensions, this.dialogs, this.notifications, operation, details, installation ?? upgrade, context.target, this.instantiation);
			if (result !== undefined && context.isCurrent()) {
				if (result) {
					await context.refresh(new ExtensionsInput(result.summary ?? { ...input.summary, id: result.package.id, version: result.package.version }, result.installationId));
				} else {
					await context.refresh();
				}
			}
		};
		if (installation && context.target === ExtensionUiTarget.Agents && packageType !== 'skill') {
			const active = installation.state === 'installed';
			secondaryActions = this.pluginMenu({
				update: active ? () => mutate('update') : undefined,
				export: active ? () => exportPluginArchive(this.plugins, installation, `${installation.package.id}-${installation.package.version}`, context.document, context.signal) : undefined,
				uninstall: active ? () => mutate('uninstall') : undefined,
				unavailable: localize({ bundle: 'ash.extensions', key: 'removalPending' }, 'Removal pending'),
			});
		} else if (installation) {
			actions.push(
				updateAction(() => mutate('update'), installation.state === 'installed'),
				{ label: localize({ bundle: 'ash.extensions', key: 'uninstall' }, 'Uninstall'), run: () => mutate('uninstall'), enabled: installation.state === 'installed' },
			);
		} else if (upgrade) {
			actions.push(updateAction(() => mutate('update')));
		} else if (!hasInstalled) {
			actions.push({
				label: localize({ bundle: 'ash.extensions', key: 'install' }, 'Install'), run: () => mutate('install'),
				enabled: !!details, primary: true, showSpinner: context.target === ExtensionUiTarget.Agents,
			});
		}
		const status = installation?.state === 'pendingRemoval'
			? localize({ bundle: 'ash.extensions', key: 'removalPending' }, 'Removal pending')
			: '';
		context.update({
			title: details?.displayName ?? input.summary.displayName, description, overview: details?.overview,
			metadata: releaseMetadata(facts),
			facts, sections, status, actions: [...actions], secondaryActions,
		});
		if (packageType === 'editorExtension' || packageType === 'editor') {
			void this.loadPackageDocument(context, facts, icon);
		} else {
			context.update({ icon });
		}
		let enabled: boolean | undefined = true;
		if (installation?.state === 'installed') {
			const catalog = await this.extensions.listEditorExtensions().catch(error => {
				if (context.target !== ExtensionUiTarget.Agents || !installation.capabilities.some(item => item.kind === 'mcp')) { throw error; }
				return undefined;
			});
			if (!context.isCurrent()) { return; }
			const policy = catalog?.extensions.find(value => value.installationId === installation.installationId);
			enabled = catalog && policy?.enabled !== false;
			if (policy) {
				context.update({
					enablement: {
						...this.switchEnablement(policy.enabled),
						change: async checked => {
							using target = new ExtensionsInput(input.summary, installation.installationId);
							await this.setEnabled(target, checked);
						},
					}
				});
				if (policy.entrypoint !== null || policy.granted) {
					actions.push({
						label: policy.granted ? localize({ bundle: 'ash.extensions', key: 'revokeExtensionsExecution' }, 'Revoke execution authorization')
							: localize({ bundle: 'ash.extensions', key: 'grantExtensionsExecution' }, 'Authorize execution'),
						run: async () => { await reviewExtensionExecution(policy, this.extensions, this.dialogs); await context.refresh(); },
					});
				}
			}
		}
		if (installation?.state === 'installed' && context.target === ExtensionUiTarget.Agents && packageType !== 'skill') {
			this.showAvailableUpdate(context, installation, actions, () => mutate('update'));
		}
		if (hasInstalled && !upgrade && (!installation || context.target !== ExtensionUiTarget.Agents)) {
			actions.push({ label: localize({ bundle: 'ash.extensions', key: 'showInstalled' }, 'Show installed versions'), run: () => context.openInstalledVersions(input.summary.id) });
			context.update({ actions });
		}
		await extensionFeaturesRegistry.resolve({
			source: ExtensionsInputSource.Registry, installation, details, enabled,
		}, input, context, this.instantiation, sections);
	}

	private setEnabled(input: ExtensionsInput, enabled: boolean): Promise<void> {
		return changeExtensionEnablement(input, this.enablement, this.extensions, this.plugins, this.editorExtensions, { enabled });
	}

	private switchEnablement(checked: boolean, enabled = true): ExtensionDetailEnablement {
		return { label: localize({ bundle: 'ash.extensions', key: 'enableExtension' }, 'Enable extension'), checked, enabled, change: checked => this.setEnabled(this.input, checked) };
	}

	private async loadPackageDocument(context: ExtensionDetailContext, facts: ExtensionDetailFacts, fallback: ExtensionDetails['icon'], loaded?: LocalizedPackage): Promise<void> {
		const { input, editorExtensions: api } = this;
		const showFallback = () => context.update({ icon: fallback });
		if (!loaded) {
			try {
				const catalog = await api.list('cached', { includeDisabled: input.source === ExtensionsInputSource.BuiltIn });
				const { identifier } = getPackageDisplayIdentity(input.summary.id);
				const descriptor = catalog.extensions.find(extension => extension.sourceKind === 'registry' && extension.id === identifier && extension.version === input.summary.version);
				if (!descriptor || !context.isCurrent()) { return showFallback(); }
				const manifest: unknown = JSON.parse(await this.localization.localizeManifest(descriptor.id, descriptor.manifestJson, catalog.generation));
				if (!isRecord(manifest)) { return showFallback(); }
				loaded = { descriptor, generation: catalog.generation, manifest };
			} catch { return showFallback(); }
		}
		if (!context.isCurrent()) { return; }
		const { descriptor, generation, manifest } = loaded;
		const title = manifestString(manifest.displayName);
		input.setLocalizedName(title);
		const description = manifestString(manifest.description);
		const attribution = getExtensionAttribution(manifest);
		const categories = Array.isArray(manifest.categories) && manifest.categories.every(category => typeof category === 'string') ? manifest.categories : undefined;
		context.update({
			...(title ? { title } : {}),
			...(description ? { description } : {}),
			facts: attribution && !facts.developer ? { ...facts, developer: { name: attribution } } : facts,
			categories,
		});
		const resourceFor = (path: string) => toExtensionResourceURI({ generation, extensionId: descriptor.id, path });
		const readDocument = async (paths: readonly string[]): Promise<ExtensionDetailDocument | undefined> => {
			for (const path of paths) {
				try {
					const resource = await resourceFor(path);
					if (!context.isCurrent()) { return undefined; }
					if (resource) { return { markdown: await api.resources.readExtensionResource(resource), source: { resource, api } }; }
				} catch { /* An optional document may be absent. */ }
			}
			return undefined;
		};
		const homepage = typeof manifest.homepage === 'string' && /^https?:\/\//iu.test(manifest.homepage) ? manifest.homepage : undefined;
		const resources: ExtensionDetailResource[] = [];
		if (homepage) {
			resources.push({ label: localize({ bundle: 'ash.extensions', key: 'detailHomepage' }, 'Homepage'), open: () => this.opener.open(homepage, { openExternal: true, allowCommands: false, fromUserGesture: true }) });
		}
		const assetIcon = async () => {
			const icon = manifest.icon;
			if (!isPackageIconPath(icon)) return showFallback();
			try {
				const uri = await loadPackageIcon(api.resources, { generation, extensionId: descriptor.id, path: icon }, context);
				if (!uri || !context.isCurrent() || input.isDisposed) return;
				input.setIcon(uri);
				context.own(toDisposable(() => input.setIcon(undefined)));
				const decorated: ExtensionDetailIcon = {
					glyph: Lxicon.extensions, uri,
					onError: () => {
						if (!context.isCurrent() || input.isDisposed) { return; }
						input.setIcon(undefined);
						showFallback();
					},
				};
				context.update({ icon: decorated });
			} catch { showFallback(); }
		};
		void assetIcon();
		const addDocument = async (name: string, paths: readonly string[]) => {
			const document = await readDocument(paths);
			if (!context.isCurrent() || !document || !('resource' in document.source)) { return; }
			const resource = document.source.resource;
			resources.push({
				label: name, open: () => this.editors.openEditor({
					resource, initialText: document.markdown, languageId: 'markdown', label: `${input.summary.displayName}/${name}`, readOnly: true, showBreadcrumbs: false,
				}, { pinned: true })
			});
			context.update({ resources: [...resources], ...(name === 'README.md' ? { readme: document } : {}) });
		};
		context.update({ resources: [...resources] });
		if (context.target === ExtensionUiTarget.IDE) { void addDocument('README.md', ['README.md', 'readme.md']); }
		await addDocument('NOTICE.md', ['NOTICE.md']);
	}

	private pluginMenu(options: {
		readonly update?: () => Promise<void>;
		readonly updateUnavailable?: string;
		readonly export?: () => Promise<void>;
		readonly uninstall?: () => Promise<void>;
		readonly unavailable: string;
	}): IAction[] {
		return [
			{ id: 'plugin.update', label: localize({ bundle: 'ash.extensions', key: 'update' }, 'Update'), icon: Lxicon.refresh, run: options.update, tooltip: options.updateUnavailable },
			{ id: 'plugin.export', label: localize({ bundle: 'ash.extensions', key: 'exportPlugin' }, 'Export'), icon: Lxicon.downloadTray, run: options.export },
			{ id: 'plugin.copyIdentifier', label: localize({ bundle: 'ash.extensions', key: 'copyPluginIdentifier' }, 'Copy identifier'), icon: Lxicon.copy, run: () => this.clipboard.writeText(getPackageDisplayIdentity(this.input.summary.id).identifier) },
			{ id: 'plugin.uninstall', label: localize({ bundle: 'ash.extensions', key: 'uninstall' }, 'Uninstall'), icon: Lxicon.trash, destructive: true, run: options.uninstall },
		].map(action => ({
			...action, enabled: !!action.run, tooltip: action.run ? '' : action.tooltip ?? options.unavailable, run: () => action.run?.(),
		}));
	}
}

function packageSections(target: ExtensionUiTarget, digest?: string): ExtensionDetailSection[] {
	return target === ExtensionUiTarget.IDE && digest
		? [{ rows: [{ label: localize({ bundle: 'ash.extensions', key: 'detailDigest' }, 'Package digest'), value: digest }] }]
		: [];
}

function updateAction(run: () => Promise<void>, enabled = true): ExtensionDetailAction {
	return { label: localize({ bundle: 'ash.extensions', key: 'update' }, 'Update'), run, enabled, primary: true, showSpinner: true };
}

function manifestString(value: unknown): string | undefined {
	return typeof value === 'string' && !value.startsWith('%') ? value : undefined;
}

export function registerExtensionPackageDetails(): void {
	extensionDetailRegistry.register(ExtensionsInput, (input, service) => {
		const providers = service.createInstance(PackageDetailsProviders, input);
		switch (input.source) {
			case ExtensionsInputSource.BuiltIn: return providers.builtIn();
			case ExtensionsInputSource.Local: return providers.local();
			case ExtensionsInputSource.Registry: return providers.registry();
		}
	});
}
